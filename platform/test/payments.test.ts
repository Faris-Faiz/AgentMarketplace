import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { buildApp } from '../src/app.ts'
import { db, hash } from '../src/shared.ts'

test('buyer pays an approved deal through Stripe Checkout and the platform confirms it with Stripe', async t => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_fixture'
  const app = await buildApp()
  const realFetch = globalThis.fetch
  const calls: { method: string; url: string; body: URLSearchParams | null; auth: string | null }[] = []
  let paid = false
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input)
    if (!url.startsWith('https://api.stripe.com/')) return realFetch(input, init)
    calls.push({ method: init?.method ?? 'GET', url, body: init?.body ? new URLSearchParams(String(init.body)) : null,
      auth: new Headers(init?.headers).get('authorization') })
    const body = url.endsWith('/checkout/sessions')
      ? { id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' }
      : { id: 'cs_test_1', payment_status: paid ? 'paid' : 'unpaid', amount_total: 8000, currency: 'myr' }
    return new Response(JSON.stringify(body), { status: 200 })
  }) as typeof fetch
  t.after(() => { globalThis.fetch = realFetch; delete process.env.STRIPE_SECRET_KEY; return app.close() })

  const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
  function account(role: 'buyer' | 'seller') {
    const id = randomUUID(), session = randomBytes(32).toString('base64url')
    db.query('INSERT INTO accounts (id, role, display_name) VALUES ($1, $2, $2)', [id, role])
    db.query("INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at) VALUES ($1, $2, 'user', '[]', $3)",
      [hash(session), id, expiresAt])
    return { id, auth: `Session ${session}` }
  }
  const buyer = account('buyer'), seller = account('seller'), outsider = account('buyer')
  const { rows: [listing] } = db.query<{ id: string }>(`INSERT INTO listings (seller_id, title, asking_minor, floor_minor, status)
    VALUES ($1, 'Lamp', 10000, 5000, 'sold') RETURNING id`, [seller.id])
  const { rows: [request] } = db.query<{ id: string }>('INSERT INTO buyer_requests (buyer_id, budget_minor) VALUES ($1, 12000) RETURNING id', [buyer.id])
  const { rows: [negotiation] } = db.query<{ id: string }>(`INSERT INTO negotiations (buyer_request_id, listing_id, buyer_id, seller_id, status, revision)
    VALUES ($1, $2, $3, $4, 'agreed', 1) RETURNING id`, [request.id, listing.id, buyer.id, seller.id])
  const { rows: [offer] } = db.query<{ id: string }>(`INSERT INTO offers (negotiation_id, revision, kind, amount_minor, currency, listing_revision, item_title, conditions, expires_at)
    VALUES ($1, 1, 'firm', 8000, 'MYR', 1, 'Lamp', '', $2) RETURNING id`, [negotiation.id, expiresAt])
  const { rows: [approval] } = db.query<{ id: string }>(`INSERT INTO approvals (offer_id, listing_id, status, decided_at, decision_source)
    VALUES ($1, $2, 'approved', $3, 'app') RETURNING id`, [offer.id, listing.id, new Date().toISOString()])
  const { rows: [deal] } = db.query<{ id: string }>(`INSERT INTO deals (buyer_id, seller_id, listing_id, offer_id, approval_id)
    VALUES ($1, $2, $3, $4, $5) RETURNING id`, [buyer.id, seller.id, listing.id, offer.id, approval.id])

  const send = (method: 'GET' | 'POST', url: string, authorization: string) =>
    app.inject({ method, url, headers: { 'idempotency-key': randomUUID(), authorization } })
  const base = `/v1/deals/${deal.id}`

  assert.equal((await send('GET', `${base}/payment`, buyer.auth)).json().status, 'unpaid')
  assert.equal((await send('POST', `${base}/payment-session`, seller.auth)).statusCode, 403)
  assert.equal((await send('POST', `${base}/payment-session`, outsider.auth)).statusCode, 404)

  const started = await send('POST', `${base}/payment-session`, buyer.auth)
  assert.equal(started.statusCode, 200)
  assert.equal(started.json().url, 'https://checkout.stripe.com/c/pay/cs_test_1')
  assert.equal(started.json().status, 'pending')
  const create = calls[0]
  assert.equal(create.auth, 'Bearer sk_test_fixture')
  assert.equal(create.body?.get('line_items[0][price_data][unit_amount]'), '8000')
  assert.equal(create.body?.get('line_items[0][price_data][currency]'), 'myr')
  assert.equal(create.body?.get('metadata[deal_id]'), deal.id)

  assert.equal((await send('POST', `${base}/payment/verify`, buyer.auth)).json().status, 'pending')
  paid = true
  const verified = await send('POST', `${base}/payment/verify`, buyer.auth)
  assert.equal(verified.json().status, 'paid')
  assert.ok(verified.json().paidAt)
  assert.equal((await send('GET', `${base}/payment`, seller.auth)).json().status, 'paid')
  assert.equal((await send('POST', `${base}/payment-session`, buyer.auth)).json().status, 'paid')
  assert.equal(calls.filter(call => call.url.endsWith('/checkout/sessions') && call.method === 'POST').length, 1)
})

test('negotiation events are append-only, participant-scoped and recorded by the platform', async t => {
  const app = await buildApp()
  t.after(() => app.close())
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
  function account(role: 'buyer' | 'seller') {
    const id = randomUUID(), session = randomBytes(32).toString('base64url'), agent = randomBytes(32).toString('base64url')
    db.query('INSERT INTO accounts (id, role, display_name) VALUES ($1, $2, $2)', [id, role])
    db.query(`INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at) VALUES ($1, $3, 'user', '[]', $4), ($2, $3, 'agent', $5, $4)`,
      [hash(session), hash(agent), id, expiresAt, JSON.stringify(['negotiations:write', 'negotiations:read'])])
    return { id, user: `Session ${session}`, agent: `Bearer ${agent}` }
  }
  const buyer = account('buyer'), seller = account('seller'), outsider = account('buyer')
  const { rows: [listing] } = db.query<{ id: string }>(`INSERT INTO listings (seller_id, title, asking_minor, floor_minor, status)
    VALUES ($1, 'Desk', 10000, 5000, 'published') RETURNING id`, [seller.id])
  const { rows: [request] } = db.query<{ id: string }>('INSERT INTO buyer_requests (buyer_id, budget_minor) VALUES ($1, 12000) RETURNING id', [buyer.id])
  const send = (method: 'GET' | 'POST', url: string, authorization: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { 'idempotency-key': randomUUID(), authorization } })

  const opened = await send('POST', '/v1/negotiations', buyer.agent, { buyerRequestId: request.id, listingId: listing.id })
  assert.equal(opened.statusCode, 201)
  const id = opened.json().id
  assert.equal((await send('POST', `/v1/negotiations/${id}/messages`, buyer.agent, { topic: 'listing.question', text: 'Is it orange?', peer: 'Yes' })).statusCode, 201)
  assert.equal((await send('POST', `/v1/negotiations/${id}/messages`, outsider.agent, { topic: 'x', text: 'spoof' })).statusCode, 404)
  assert.equal((await send('POST', `/v1/negotiations/${id}/messages`, buyer.user, { topic: 'x', text: 'human' })).statusCode, 403)

  const read = await send('GET', `/v1/negotiations/${id}/events`, buyer.user)
  assert.deepEqual(read.json().items.map((e: { kind: string }) => e.kind), ['opened', 'message'])
  assert.equal(read.json().items[1].body.reply, 'Yes')
  assert.equal((await send('GET', `/v1/negotiations/${id}/events`, seller.user)).json().items.length, 2)
  assert.equal((await send('GET', `/v1/negotiations/${id}/events`, outsider.user)).statusCode, 404)
  assert.equal((await send('GET', `/v1/buyer-requests/${request.id}/negotiations`, buyer.user)).json().items[0].eventCount, 2)
  // The buyer's safety screening is for the buyer only: stored private, and hidden from the seller even if an old row is shared.
  const screening = await send('POST', `/v1/negotiations/${id}/messages`, buyer.agent, { topic: 'guardrail', text: 'Blocked: unsafe' })
  assert.equal(screening.statusCode, 201)
  assert.equal(screening.json().private, true)
  assert.ok((await send('GET', `/v1/negotiations/${id}/events`, buyer.user)).json().items.some((e: { body: { topic?: string } }) => e.body.topic === 'guardrail'))
  assert.ok(!(await send('GET', `/v1/negotiations/${id}/events`, seller.user)).json().items.some((e: { body: { topic?: string } }) => e.body.topic === 'guardrail'))
  db.query("INSERT INTO negotiation_events (negotiation_id, actor, kind, body, visible_to) VALUES ($1, 'buyer_agent', 'message', $2, 'both')",
    [id, JSON.stringify({ topic: 'caution', text: 'legacy shared note' })])
  assert.ok(!(await send('GET', `/v1/negotiations/${id}/events`, seller.user)).json().items.some((e: { body: { topic?: string } }) => e.body.topic === 'caution'))
  assert.throws(() => db.query("UPDATE negotiation_events SET actor = 'system'"), /append-only/)
  assert.throws(() => db.query('DELETE FROM negotiation_events'), /append-only/)
})
