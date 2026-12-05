import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { buildApp } from '../src/app.ts'
import { db, hash } from '../src/shared.ts'

test('a buyer saves a card once and pays approved deals with it, no checkout page', async t => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_fixture'
  const app = await buildApp()
  const realFetch = globalThis.fetch
  const calls: { method: string; url: string; body: URLSearchParams | null; key: string | null }[] = []
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input)
    if (!url.startsWith('https://api.stripe.com/')) return realFetch(input, init)
    calls.push({ method: init?.method ?? 'GET', url, body: init?.body ? new URLSearchParams(String(init.body)) : null, key: new Headers(init?.headers).get('idempotency-key') })
    const body = url.endsWith('/customers') ? { id: 'cus_1' }
      : url.endsWith('/checkout/sessions') ? { id: 'cs_setup_1', url: 'https://checkout.stripe.com/c/setup/cs_setup_1' }
      : url.includes('/checkout/sessions/') ? { id: 'cs_setup_1', status: 'complete', customer: 'cus_1',
        setup_intent: { status: 'succeeded', payment_method: { id: 'pm_1', card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 } } } }
      : url.endsWith('/payment_intents') ? { id: 'pi_1', status: 'succeeded' }
      : {}
    return new Response(JSON.stringify(body), { status: 200 })
  }) as typeof fetch
  t.after(() => { globalThis.fetch = realFetch; delete process.env.STRIPE_SECRET_KEY; return app.close() })

  const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
  function account(role: 'buyer' | 'seller') {
    const id = randomUUID(), session = randomBytes(32).toString('base64url')
    db.query('INSERT INTO accounts (id, role, display_name) VALUES ($1, $2, $2)', [id, role])
    db.query("INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at) VALUES ($1, $2, 'user', '[]', $3)", [hash(session), id, expiresAt])
    return { id, auth: `Session ${session}` }
  }
  const buyer = account('buyer'), seller = account('seller')
  function deal(amount: number) {
    const { rows: [listing] } = db.query<{ id: string }>(`INSERT INTO listings (seller_id, title, asking_minor, floor_minor, status) VALUES ($1, 'Lamp', 10000, 5000, 'sold') RETURNING id`, [seller.id])
    const { rows: [request] } = db.query<{ id: string }>('INSERT INTO buyer_requests (buyer_id, budget_minor) VALUES ($1, 12000) RETURNING id', [buyer.id])
    const { rows: [n] } = db.query<{ id: string }>(`INSERT INTO negotiations (buyer_request_id, listing_id, buyer_id, seller_id, status, revision) VALUES ($1, $2, $3, $4, 'agreed', 1) RETURNING id`, [request.id, listing.id, buyer.id, seller.id])
    const { rows: [offer] } = db.query<{ id: string }>(`INSERT INTO offers (negotiation_id, revision, kind, amount_minor, currency, listing_revision, item_title, conditions, expires_at) VALUES ($1, 1, 'firm', $2, 'MYR', 1, 'Lamp', '', $3) RETURNING id`, [n.id, amount, expiresAt])
    const { rows: [approval] } = db.query<{ id: string }>(`INSERT INTO approvals (offer_id, listing_id, status, decided_at, decision_source) VALUES ($1, $2, 'approved', $3, 'app') RETURNING id`, [offer.id, listing.id, new Date().toISOString()])
    return db.query<{ id: string }>(`INSERT INTO deals (buyer_id, seller_id, listing_id, offer_id, approval_id) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [buyer.id, seller.id, listing.id, offer.id, approval.id]).rows[0].id
  }
  const send = (method: 'GET' | 'POST' | 'DELETE', url: string, authorization: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { 'idempotency-key': randomUUID(), authorization } })

  assert.equal((await send('GET', '/v1/wallet', buyer.auth)).json().card, null)
  assert.equal((await send('GET', '/v1/wallet', seller.auth)).statusCode, 403)
  const first = deal(8000)
  assert.equal((await send('POST', `/v1/deals/${first}/pay-saved`, buyer.auth)).statusCode, 409)

  const started = await send('POST', '/v1/wallet/setup-session', buyer.auth)
  assert.equal(started.json().url, 'https://checkout.stripe.com/c/setup/cs_setup_1')
  assert.equal(calls.find(call => call.url.endsWith('/checkout/sessions'))?.body?.get('mode'), 'setup')
  const saved = await send('POST', '/v1/wallet/verify', buyer.auth, { sessionId: 'cs_setup_1' })
  assert.deepEqual(saved.json().card, { brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 })

  // Two deals, one saved card, and the charge is the approved price.
  const paid = await send('POST', `/v1/deals/${first}/pay-saved`, buyer.auth)
  assert.equal(paid.json().status, 'paid')
  const charge = calls.find(call => call.url.endsWith('/payment_intents'))
  assert.equal(charge?.body?.get('amount'), '8000')
  assert.equal(charge?.body?.get('off_session'), 'true')
  assert.equal(charge?.body?.get('payment_method'), 'pm_1')
  const second = deal(5000)
  assert.equal((await send('POST', `/v1/deals/${second}/pay-saved`, buyer.auth)).json().status, 'paid')
  assert.equal((await send('POST', `/v1/deals/${second}/pay-saved`, seller.auth)).statusCode, 403)

  assert.equal((await send('DELETE', '/v1/wallet', buyer.auth)).json().card, null)
})
