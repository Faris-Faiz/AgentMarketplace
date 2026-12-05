import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { buildApp } from '../src/app.ts'
import { autoDelivery } from '../src/delivery.ts'
import { db, hash } from '../src/shared.ts'

test('a buyer saves an address, a deal ships to it, and the seller and buyer move it to delivered', async t => {
  const app = await buildApp()
  t.after(() => app.close())
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
  function account(role: 'buyer' | 'seller') {
    const id = randomUUID(), session = randomBytes(32).toString('base64url')
    db.query('INSERT INTO accounts (id, role, display_name) VALUES ($1, $2, $2)', [id, role])
    db.query("INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at) VALUES ($1, $2, 'user', '[]', $3)", [hash(session), id, expiresAt])
    return { id, auth: `Session ${session}` }
  }
  const buyer = account('buyer'), seller = account('seller'), outsider = account('buyer')
  function deal() {
    const { rows: [listing] } = db.query<{ id: string }>(`INSERT INTO listings (seller_id, title, asking_minor, floor_minor, status) VALUES ($1, 'GPU', 10000, 5000, 'sold') RETURNING id`, [seller.id])
    const { rows: [request] } = db.query<{ id: string }>('INSERT INTO buyer_requests (buyer_id, budget_minor) VALUES ($1, 12000) RETURNING id', [buyer.id])
    const { rows: [n] } = db.query<{ id: string }>(`INSERT INTO negotiations (buyer_request_id, listing_id, buyer_id, seller_id, status, revision) VALUES ($1, $2, $3, $4, 'agreed', 1) RETURNING id`, [request.id, listing.id, buyer.id, seller.id])
    const { rows: [offer] } = db.query<{ id: string }>(`INSERT INTO offers (negotiation_id, revision, kind, amount_minor, currency, listing_revision, item_title, conditions, expires_at) VALUES ($1, 1, 'firm', 8000, 'MYR', 1, 'GPU', '', $2) RETURNING id`, [n.id, expiresAt])
    const { rows: [approval] } = db.query<{ id: string }>(`INSERT INTO approvals (offer_id, listing_id, status, decided_at, decision_source) VALUES ($1, $2, 'approved', $3, 'app') RETURNING id`, [offer.id, listing.id, new Date().toISOString()])
    return db.query<{ id: string }>(`INSERT INTO deals (buyer_id, seller_id, listing_id, offer_id, approval_id) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [buyer.id, seller.id, listing.id, offer.id, approval.id]).rows[0].id
  }
  const send = (method: 'GET' | 'POST' | 'PUT', url: string, authorization: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { 'idempotency-key': randomUUID(), authorization } })
  const home = { recipient: 'Aina Rahman', phone: '+60123456789', line1: '12 Jalan Bukit Bintang', city: 'Kuala Lumpur', state: 'Wilayah Persekutuan', postcode: '55100' }

  assert.equal((await send('GET', '/v1/address', buyer.auth)).json(), null)
  assert.equal((await send('PUT', '/v1/address', seller.auth, home)).statusCode, 403)
  const first = deal()
  assert.equal((await send('POST', `/v1/deals/${first}/delivery`, buyer.auth)).statusCode, 409)

  assert.equal((await send('PUT', '/v1/address', buyer.auth, home)).statusCode, 200)
  assert.equal((await send('GET', '/v1/address', buyer.auth)).json().deliverByDefault, false)
  assert.equal((await send('POST', `/v1/deals/${first}/delivery`, outsider.auth)).statusCode, 404)
  const requested = await send('POST', `/v1/deals/${first}/delivery`, buyer.auth)
  assert.equal(requested.json().status, 'requested')
  assert.equal(requested.json().automatic, false)

  // A later address change does not redirect a parcel that is already requested.
  await send('PUT', '/v1/address', buyer.auth, { ...home, line1: '99 Somewhere Else' })
  assert.equal((await send('GET', `/v1/deals/${first}/delivery`, seller.auth)).json().address.line1, '12 Jalan Bukit Bintang')

  assert.equal((await send('POST', `/v1/deals/${first}/delivery/received`, buyer.auth)).statusCode, 409)
  assert.equal((await send('POST', `/v1/deals/${first}/delivery/ship`, buyer.auth, { courier: 'J&T', trackingNumber: 'JT1' })).statusCode, 403)
  const shipped = await send('POST', `/v1/deals/${first}/delivery/ship`, seller.auth, { courier: 'J&T', trackingNumber: 'JT123' })
  assert.equal(shipped.json().status, 'shipped')
  assert.equal(shipped.json().trackingNumber, 'JT123')
  assert.equal((await send('POST', `/v1/deals/${first}/delivery/received`, buyer.auth)).json().status, 'delivered')

  // With "deliver automatically" on, approving a deal asks for delivery with no click.
  await send('PUT', '/v1/address', buyer.auth, { ...home, deliverByDefault: true })
  const second = deal()
  autoDelivery(db, second, buyer.id)
  const auto = (await send('GET', `/v1/deals/${second}/delivery`, buyer.auth)).json()
  assert.equal(auto.status, 'requested')
  assert.equal(auto.automatic, true)
})
