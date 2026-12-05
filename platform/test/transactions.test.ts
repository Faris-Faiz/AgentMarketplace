import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import type { TestContext } from 'node:test'
import { buildApp } from '../src/app.ts'
import { demoAgentScopes } from '../src/auth.ts'
import { db, hash } from '../src/shared.ts'

let app: Awaited<ReturnType<typeof buildApp>>

async function identity(role: 'seller' | 'buyer') {
  const { rows: [user] } = await db.query('INSERT INTO accounts (role, display_name) VALUES ($1, $1) RETURNING id', [role])
  const session = randomBytes(32).toString('base64url')
  const bearer = randomBytes(32).toString('base64url')
  const expiresAt = new Date(Date.now() + 86400000).toISOString()
  db.query(`INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at) VALUES
    ($1, $2, 'user', '[]', $5), ($3, $2, 'agent', $4, $5)`,
  [hash(session), user.id, hash(bearer), JSON.stringify(demoAgentScopes[role]), expiresAt])
  return { id: user.id, user: 'Session ' + session, agent: 'Bearer ' + bearer }
}

type Identity = Awaited<ReturnType<typeof identity>>

function postRequest(path: string, authorization: string, payload: object, key: string = randomUUID()) {
  return { method: 'POST' as const, url: '/v1' + path, headers: { authorization, 'idempotency-key': key }, payload }
}
function post(...args: Parameters<typeof postRequest>) {
  return app.inject(postRequest(...args))
}
function get(path: string, authorization: string) {
  return app.inject({ method: 'GET', url: '/v1' + path, headers: { authorization } })
}
type Response = { statusCode: number, body: string }
function body(response: Response, status: number) {
  assert.equal(response.statusCode, status, response.body)
  return JSON.parse(response.body)
}

function isolatedPost(t: TestContext, request: ReturnType<typeof postRequest>, onStart?: () => void) {
  const script = `
    import { buildApp } from ${JSON.stringify(new URL('../src/app.ts', import.meta.url).href)}
    import { db } from ${JSON.stringify(new URL('../src/shared.ts', import.meta.url).href)}
    const app = await buildApp()
    app.addHook('preHandler', (_request, _reply, done) => {
      setImmediate(() => process.send('started'))
      done()
    })
    const { statusCode, body } = await app.inject(JSON.parse(process.argv[1]))
    await app.close()
    db.end()
    process.send({ statusCode, body })
  `
  return new Promise<Response>((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '--eval', script, JSON.stringify(request)], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'], signal: t.signal,
    })
    let response: Response | undefined
    child.on('message', message => {
      if (message === 'started') onStart?.()
      else response = message as Response
    })
    child.once('error', reject)
    child.once('close', code => {
      if (code === 0 && response) resolve(response)
      else reject(new Error(`Isolated request exited with code ${code}`))
    })
  })
}

before(async () => {
  app = await buildApp()
})

after(async () => {
  await app?.close()
  db.end()
})

async function listing(seller: Identity) {
  const { rows } = await db.query(`INSERT INTO listings (seller_id, title, asking_minor, floor_minor, status)
    VALUES ($1, 'Desk lamp', 14000, 8200, 'published') RETURNING id`, [seller.id])
  return rows[0].id as string
}

async function negotiate(listingId: string, buyer: Identity) {
  const request = await db.query('INSERT INTO buyer_requests (buyer_id, budget_minor) VALUES ($1, 13000) RETURNING id', [buyer.id])
  return body(await post('/negotiations', buyer.agent, { listingId, buyerRequestId: request.rows[0].id }), 201)
}

function firm(id: string, seller: Identity, expectedRevision = 0, amountMinor = 11300) {
  return post(`/negotiations/${id}/offers`, seller.agent, {
    kind: 'firm', expectedRevision, amountMinor, currency: 'MYR', conditions: 'Shade included',
  })
}
function reserve(offer: { negotiationId: string, id: string, revision: number }, buyer: Identity) {
  return post(`/negotiations/${offer.negotiationId}/approvals`, buyer.agent, {
    offerId: offer.id, offerRevision: offer.revision,
  })
}
function decide(id: string, auth: string, offerRevision: number, decision = 'yes', key?: string) {
  return post(`/approvals/${id}/decision`, auth, { offerRevision, decision }, key)
}

test('worker writes are bound to the request revision and one human approval fulfills it', async () => {
  const seller = await identity('seller')
  const buyer = await identity('buyer')
  const { rows: [agent] } = db.query("INSERT INTO agents (user_id, name) VALUES ($1, 'Seller') RETURNING id", [seller.id])
  const request = body(await post('/buyer-requests', buyer.user, { query: 'lamp', budgetMinor: 13000, currency: 'MYR' }), 201)
  const listingId = await listing(seller)
  const create = { buyerRequestId: request.id, listingId }
  body(await post('/negotiations', buyer.agent, { ...create, expectedBuyerRequestRevision: 2 }), 409)
  const first = body(await post('/negotiations', buyer.agent, { ...create, expectedBuyerRequestRevision: 1 }), 201)
  const rival = body(await post('/negotiations', buyer.agent, { ...create, listingId: await listing(seller) }), 201)
  const offersPath = '/negotiations/' + first.id + '/offers'
  const proposal = { kind: 'propose', expectedRevision: 0, amountMinor: 10000, currency: 'MYR' }
  body(await post(offersPath, buyer.agent, { ...proposal, expectedBuyerRequestRevision: 2 }), 409)
  body(await post(offersPath, buyer.agent, { ...proposal, expectedListingRevision: 99 }), 409)
  assert.equal(body(await post(offersPath, buyer.agent, { ...proposal, expectedBuyerRequestRevision: 1 }), 201).actor, 'buyer')
  const offer = body(await firm(first.id, seller, 1), 201)
  assert.equal(offer.actor, 'seller')
  const approvalsPath = '/negotiations/' + first.id + '/approvals'
  const terms = { offerId: offer.id, offerRevision: offer.revision }
  body(await post(approvalsPath, buyer.agent, { ...terms, expectedBuyerRequestRevision: 2 }), 409)
  const hold = body(await post(approvalsPath, buyer.agent, { ...terms, expectedBuyerRequestRevision: 1 }), 201)
  const rivalOffer = body(await firm(rival.id, seller), 201)
  const otherHold = body(await reserve(rivalOffer, buyer), 201)
  const result = body(await decide(hold.id, buyer.user, offer.revision), 200)
  const deal = body(await get('/deals/' + result.dealId, buyer.agent), 200)
  assert.equal(deal.sellerAgentId, agent.id)
  assert.equal(deal.status, 'approved')
  const closed = body(await get('/buyer-requests/' + request.id, buyer.agent), 200)
  assert.equal(closed.status, 'closed')
  assert.equal(closed.revision, 2)
  body(await post('/negotiations', buyer.agent, { ...create, expectedBuyerRequestRevision: 2 }), 409)
  assert.equal(body(await get('/approvals/' + otherHold.id, buyer.user), 200).status, 'stale')
  body(await decide(otherHold.id, buyer.user, rivalOffer.revision), 409)
})

test('two processes contend for one hold, and decline and approval retries survive process exit', { timeout: 15000 }, async t => {
  const [seller, a, b] = await Promise.all([identity('seller'), identity('buyer'), identity('buyer')])
  const listingId = await listing(seller)
  const buyers = [a, b]
  const negotiations = await Promise.all(buyers.map(buyer => negotiate(listingId, buyer)))
  const offers = await Promise.all(negotiations.map(async n => body(await firm(n.id, seller), 201)))

  // An independent connection holds the SQLite write lock until both requests start.
  assert.ok(process.env.SQLITE_PATH)
  const lock = new DatabaseSync(process.env.SQLITE_PATH)
  lock.exec('BEGIN IMMEDIATE')
  const started = Promise.withResolvers<void>()
  let waiting = 0
  const pending = Promise.all(buyers.map((buyer, i) => {
    const offer = offers[i]
    return isolatedPost(t, postRequest(`/negotiations/${offer.negotiationId}/approvals`, buyer.agent, {
      offerId: offer.id, offerRevision: offer.revision,
    }), () => {
      if (++waiting === buyers.length) started.resolve()
    })
  }))
  try {
    await Promise.race([started.promise, pending.then(() => assert.fail('Reservations completed while the write lock was held'))])
    for (const buyer of buyers) {
      assert.deepEqual(body(await get('/workspace', buyer.user), 200).approvals, [])
    }
  } finally {
    lock.close()
  }
  const responses = await pending
  assert.deepEqual(responses.map(r => r.statusCode).sort(), [201, 409])
  const winner = responses.findIndex(r => r.statusCode === 201)
  const loser = 1 - winner
  const first = body(responses[winner], 201)
  const { rows: holds } = db.query('SELECT id FROM approvals WHERE listing_id = $1', [listingId])
  assert.deepEqual(holds.map(row => row.id), [first.id])
  assert.equal((await decide(first.id, buyers[winner].agent, 1)).statusCode, 403)
  assert.equal((await decide(first.id, buyers[loser].user, 1)).statusCode, 404)
  const declined = body(await isolatedPost(t, postRequest(`/approvals/${first.id}/decision`, buyers[winner].user, {
    offerRevision: 1, decision: 'no',
  })), 200)
  assert.equal(declined.status, 'declined')
  assert.deepEqual(body(await decide(first.id, buyers[winner].user, 1, 'no'), 200), declined)
  assert.equal((await decide(first.id, buyers[winner].user, 1)).statusCode, 409)

  const approvedBy = buyers[loser].user
  const hold = body(await reserve(offers[loser], buyers[loser]), 201)
  assert.equal(hold.status, 'pending')
  assert.equal(hold.itemTitle, 'Desk lamp')
  assert.equal(hold.amountMinor, 11300)
  assert.equal(hold.currency, 'MYR')
  assert.equal(hold.conditions, 'Shade included')
  assert.deepEqual(hold.decisionChannels, ['app'])
  const key = randomUUID()
  const results = await Promise.all([key, key, randomUUID()].map(k =>
    isolatedPost(t, postRequest(`/approvals/${hold.id}/decision`, approvedBy, { offerRevision: 1, decision: 'yes' }, k))))
  const [accepted, retry, duplicate] = results.map(r => body(r, 200))
  assert.equal(accepted.status, 'approved')
  assert.ok(accepted.dealId)
  assert.equal(accepted.decisionSource, 'app')
  assert.equal(new Date(accepted.decidedAt).toISOString(), accepted.decidedAt)
  assert.deepEqual(retry, accepted)
  assert.deepEqual(duplicate, accepted)
  assert.deepEqual(body(await decide(hold.id, approvedBy, 1, 'yes', key), 200), accepted)
  assert.equal((await decide(hold.id, approvedBy, 1, 'no')).statusCode, 409)
  assert.equal((await db.query('SELECT id FROM deals WHERE listing_id = $1', [listingId])).rowCount, 1)
  assert.equal((await db.query('SELECT status FROM listings WHERE id = $1', [listingId])).rows[0].status, 'sold')
  for (const auth of [seller.agent, approvedBy]) {
    const deal = body(await get('/deals/' + accepted.dealId, auth), 200)
    assert.equal(deal.approvedAt, accepted.decidedAt)
    for (const term of ['offerRevision', 'offerId', 'itemTitle', 'listingRevision', 'amountMinor', 'currency', 'conditions', 'expiresAt']) {
      assert.equal(deal[term], hold[term])
    }
  }
  assert.equal((await get('/deals/' + accepted.dealId, buyers[winner].agent)).statusCode, 404)
})

test('changed listing or offer requires fresh consent, and expiry releases a competing hold', async () => {
  const [seller, buyer, other] = await Promise.all([identity('seller'), identity('buyer'), identity('buyer')])
  const listingId = await listing(seller)
  const n = await negotiate(listingId, buyer)
  const initial = body(await firm(n.id, seller), 201)
  const first = body(await reserve(initial, buyer), 201)
  assert.equal((await decide(first.id, buyer.user, 0)).statusCode, 409)
  const revised = body(await firm(n.id, seller, 1, 11500), 201)
  assert.equal((await firm(n.id, seller, 1)).statusCode, 409)
  assert.equal((await decide(first.id, buyer.user, 1)).statusCode, 409)
  assert.equal(body(await get('/approvals/' + first.id, buyer.user), 200).status, 'stale')
  const second = body(await reserve(revised, buyer), 201)
  await db.query("UPDATE listings SET title = 'Blue desk lamp', revision = revision + 1 WHERE id = $1", [listingId])
  const afterEdit = body(await get('/workspace', buyer.user), 200)
  assert.deepEqual(afterEdit.approvals.map((a: { status: string }) => a.status), ['stale', 'stale'])
  assert.equal((await decide(second.id, buyer.user, 2)).statusCode, 409)
  assert.equal((await reserve(revised, buyer)).statusCode, 409)

  const rival = await negotiate(listingId, other)
  const rivalOffer = body(await firm(rival.id, seller), 201)
  const rivalHold = body(await reserve(rivalOffer, other), 201)
  assert.equal(rivalHold.itemTitle, 'Blue desk lamp')
  // Advance just this offer past its deadline without sleeping or relying on system clock scheduling.
  await db.query("UPDATE offers SET expires_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 second') WHERE id = $1", [rivalOffer.id])
  assert.equal(body(await get('/approvals/' + rivalHold.id, other.agent), 200).status, 'expired')
  assert.equal(body(await get('/workspace', other.user), 200).approvals[0].status, 'expired')
  assert.equal((await decide(rivalHold.id, other.user, 1)).statusCode, 410)
  assert.equal((await reserve(rivalOffer, other)).statusCode, 410)
  const fresh = body(await firm(n.id, seller, 2), 201)
  const freshHold = body(await reserve(fresh, buyer), 201)
  assert.equal(freshHold.status, 'pending')
  assert.equal(body(await post(`/negotiations/${n.id}/close`, seller.agent, { reason: 'withdrawn', expectedRevision: 3 }), 200).status, 'closed')
  assert.equal((await decide(freshHold.id, buyer.user, 3)).statusCode, 409)
  assert.equal((await db.query('SELECT id FROM deals WHERE listing_id = $1', [listingId])).rowCount, 0)
})

test('private bargaining limits, participant-only reads, and immutable offer history', async () => {
  const [seller, buyer, outsider] = await Promise.all([identity('seller'), identity('buyer'), identity('buyer')])
  const listingId = await listing(seller)
  const n = await negotiate(listingId, buyer)
  const path = `/negotiations/${n.id}`
  const bid = { expectedRevision: 0, amountMinor: 5000, currency: 'MYR', kind: 'propose' }
  assert.equal((await post(path + '/offers', buyer.user, bid)).statusCode, 403)
  assert.equal((await post(path + '/offers', seller.agent, bid)).statusCode, 403)
  assert.equal((await post(path + '/offers', buyer.agent, { ...bid, amountMinor: 13100 })).statusCode, 409)
  assert.equal((await firm(n.id, seller, 0, 8100)).statusCode, 409)
  const proposal = body(await post(path + '/offers', buyer.agent, bid), 201)
  assert.equal(new Date(proposal.expiresAt).toISOString(), proposal.expiresAt)
  assert.equal((await reserve(proposal, buyer)).statusCode, 409)
  const aboveBudget = body(await firm(n.id, seller, 1, 13200), 201)
  assert.equal((await reserve(aboveBudget, buyer)).statusCode, 409)
  assert.equal((await get(path, outsider.agent)).statusCode, 404)
  assert.equal((await get(path + '/offers', outsider.user)).statusCode, 404)
  assert.equal((await post('/negotiations', outsider.agent, { listingId, buyerRequestId: n.buyerRequestId })).statusCode, 404)
  assert.equal((await firm(n.id, buyer, 2)).statusCode, 403)
  for (const auth of [seller.user, buyer.agent]) {
    const visible = body(await get(path, auth), 200)
    const firstPage = body(await get(path + '/offers?limit=1', auth), 200)
    const lastPage = body(await get(path + '/offers?cursor=' + firstPage.nextCursor, auth), 200)
    assert.equal(visible.revision, 2)
    assert.deepEqual(firstPage.items, [proposal])
    assert.deepEqual(lastPage.items, [aboveBudget])
    assert.equal(lastPage.nextCursor, null)
    assert.doesNotMatch(JSON.stringify({ visible, firstPage, lastPage }), /budget|floor|:(?:8200|13000)[,}]/i)
  }
  const terms = { kind: 'firm', expectedRevision: 2, amountMinor: 11300, currency: 'MYR' }
  assert.equal((await post(path + '/offers', seller.agent, { ...terms, expiresAt: '2000-01-01T07:30:00+08:00' })).statusCode, 410)
  const withinBudget = body(await post(path + '/offers', seller.agent, {
    ...terms, expiresAt: '2099-01-01T07:30:00.123456+08:00',
  }), 201)
  assert.equal(withinBudget.expiresAt, '2098-12-31T23:30:00.123Z')
  const hold = body(await reserve(withinBudget, buyer), 201)
  assert.equal(hold.expiresAt, withinBudget.expiresAt)
  assert.equal((await get('/approvals/' + hold.id, seller.user)).statusCode, 404)
  assert.equal((await get('/approvals/' + hold.id, outsider.agent)).statusCode, 404)
  await db.query('UPDATE buyer_requests SET budget_minor = 11000 WHERE id = $1', [n.buyerRequestId])
  assert.equal((await decide(hold.id, buyer.user, withinBudget.revision)).statusCode, 409)
  assert.deepEqual(body(await get('/approvals/' + hold.id, buyer.user), 200), hold)
  assert.equal((await db.query('SELECT id FROM deals WHERE listing_id = $1', [listingId])).rowCount, 0)
})

test('workspace exposes only human-owned summaries and prioritizes pending approvals', async () => {
  const [buyer, seller, otherBuyer, otherSeller] = await Promise.all([
    identity('buyer'), identity('seller'), identity('buyer'), identity('seller'),
  ])
  const [pendingListing, soldListing] = await Promise.all([listing(seller), listing(seller)])
  const pendingNegotiation = await negotiate(pendingListing, buyer)
  const pending = body(await reserve(body(await firm(pendingNegotiation.id, seller), 201), buyer), 201)
  const soldNegotiation = await negotiate(soldListing, buyer)
  const approved = body(await reserve(body(await firm(soldNegotiation.id, seller), 201), buyer), 201)
  const { dealId } = body(await decide(approved.id, buyer.user, 1), 200)
  const deals = [{ id: dealId, listingId: soldListing, itemTitle: 'Desk lamp', amountMinor: 11300,
    currency: 'MYR', meetupId: null }]
  const summary = body(await get('/workspace', buyer.user), 200)
  assert.equal(summary.role, 'buyer')
  assert.deepEqual(summary.listings, [])
  assert.deepEqual(summary.deals, deals)
  assert.deepEqual(summary.approvals, [pending, approved].map((a, i) => ({
    id: a.id, negotiationId: a.negotiationId, listingId: a.listingId, itemTitle: a.itemTitle,
    amountMinor: a.amountMinor, currency: a.currency, conditions: a.conditions, offerRevision: a.offerRevision,
    expiresAt: a.expiresAt, status: i === 0 ? 'pending' : 'approved', dealId: i === 0 ? null : dealId,
  })))
  assert.deepEqual(body(await get('/workspace', seller.user), 200), {
    role: 'seller', approvals: [], deals, listings: [pendingListing, soldListing].sort().map(id => ({
      id, title: 'Desk lamp', status: id === soldListing ? 'sold' : 'published',
      revision: id === soldListing ? 2 : 1, askingMinor: 14000, currency: 'MYR',
    })),
  })
  for (const [role, auth] of [['buyer', otherBuyer.user], ['seller', otherSeller.user]]) {
    assert.deepEqual(body(await get('/workspace', auth), 200), { role, approvals: [], deals: [], listings: [] })
  }
  // Even a credential with an explicit workspace scope cannot stand in for a human.
  await db.query("UPDATE credentials SET scopes = json_insert(scopes, '$[#]', 'workspace:read') WHERE kind = 'agent' AND user_id IN ($1, $2)", [buyer.id, seller.id])
  for (const token of [buyer.agent, seller.agent]) {
    assert.equal(body(await get('/workspace', token), 403).code, 'FORBIDDEN')
  }
  assert.equal((await app.inject({ url: '/v1/workspace' })).statusCode, 401)
  assert.equal((await get('/workspace?userId=' + buyer.id, otherBuyer.user)).statusCode, 400)
})

test('workspace caps seller listings with a stable order', async () => {
  const seller = await identity('seller')
  const { rows } = db.query(`WITH RECURSIVE numbers(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 51)
    INSERT INTO listings (seller_id, title, asking_minor, floor_minor)
    SELECT $1, 'Desk lamp', 100, 80 FROM numbers RETURNING id`, [seller.id])
  const summary = body(await get('/workspace', seller.user), 200)
  assert.deepEqual(summary.listings.map((l: { id: string }) => l.id), rows.map(l => l.id).sort().slice(0, 50))
})

test('editing a buyer request invalidates its old hold and cancellation stops further negotiation', async () => {
  const seller = await identity('seller')
  const buyer = await identity('buyer')
  const listingId = await listing(seller)
  const request = body(await post('/buyer-requests', buyer.user, { query: 'lamp', budgetMinor: 14000, currency: 'MYR' }), 201)
  const path = '/buyer-requests/' + request.id
  const create = { buyerRequestId: request.id, listingId }
  const n = body(await post('/negotiations', buyer.agent, create), 201)
  const offer = body(await firm(n.id, seller), 201)
  const held = body(await reserve(offer, buyer), 201)
  const edit = { ...postRequest(path, buyer.user, { expectedRevision: 1, budgetMinor: 13000 }), method: 'PATCH' as const }
  const foreignBuyer = await identity('buyer')
  body(await app.inject({ ...edit, headers: { ...edit.headers, authorization: foreignBuyer.user } }), 404)
  const updated = body(await app.inject(edit), 200)
  assert.equal(updated.revision, 2)
  assert.equal(updated.status, 'active')
  assert.equal(updated.budgetMinor, 13000)
  assert.deepEqual(body(await app.inject(edit), 200), updated)
  body(await app.inject({ ...edit, headers: { ...edit.headers, 'idempotency-key': randomUUID() } }), 409)
  assert.equal(body(await get('/approvals/' + held.id, buyer.user), 200).status, 'stale')
  body(await decide(held.id, buyer.user, offer.revision), 409)
  assert.equal(body(await get('/negotiations/' + n.id, buyer.agent), 200).status, 'closed')
  const canceled = body(await app.inject({
    ...postRequest(path, buyer.user, { expectedRevision: 2, status: 'canceled' }), method: 'PATCH',
  }), 200)
  assert.equal(canceled.status, 'canceled')
  assert.equal(canceled.revision, 3)
  assert.deepEqual(body(await get(path + '/matches', buyer.agent), 200).items, [])
  body(await post('/negotiations', buyer.agent, { ...create, expectedBuyerRequestRevision: 3 }), 409)
})

test('a seller lists their own inventory and buyer conversations without private buyer data', async () => {
  const [seller, other, buyer] = await Promise.all([identity('seller'), identity('seller'), identity('buyer')])
  const listingId = await listing(seller)
  await listing(other)
  const inventory = body(await get('/my/listings', seller.user), 200)
  assert.deepEqual(inventory.items.map((item: { id: string }) => item.id), [listingId])
  assert.equal(inventory.items[0].floorMinor > 0, true)
  body(await get('/my/listings', buyer.user), 403)

  const n = await negotiate(listingId, buyer)
  body(await post(`/negotiations/${n.id}/offers`, buyer.agent, { kind: 'propose', expectedRevision: 0, amountMinor: 9000, currency: 'MYR' }), 201)
  const offer = body(await firm(n.id, seller, 1), 201)
  body(await reserve(offer, buyer), 201)

  const { items } = body(await get('/negotiations', seller.user), 200)
  assert.equal(items.length, 1)
  assert.equal(items[0].id, n.id)
  assert.equal(items[0].offerCount, 2)
  assert.equal(items[0].approvalStatus, 'pending')
  assert.equal(items[0].lastOffer.actor, 'seller')
  assert.match(items[0].counterpartAlias, /^Buyer [0-9A-F]{4}$/)
  const text = JSON.stringify(items)
  assert.equal(text.includes(buyer.id), false)
  assert.equal(text.includes('budget'), false)
  assert.equal(text.includes('floor'), false)
  assert.deepEqual(body(await get('/negotiations', other.user), 200).items, [])
  assert.equal(body(await get('/negotiations', buyer.user), 200).items[0].counterpartAlias.startsWith('Seller '), true)
  body(await get('/negotiations', seller.agent), 403)
})

test('restocking changes inventory attributes without invalidating a buyer hold', async () => {
  const [seller, other, buyer] = await Promise.all([identity('seller'), identity('seller'), identity('buyer')])
  const listingId = await listing(seller)
  const before = body(await get('/my/listings', seller.user), 200).items[0]
  const put = (auth: string, payload: object, id = listingId) => app.inject({
    method: 'PUT', url: `/v1/listings/${id}/inventory`, headers: { authorization: auth, 'idempotency-key': randomUUID() }, payload })
  const n = await negotiate(listingId, buyer)
  const offer = body(await firm(n.id, seller), 201)
  const hold = body(await reserve(offer, buyer), 201)
  const updated = body(await put(seller.user, { stock: 7, sku: 'LMP-9' }), 200)
  assert.equal(updated.revision, before.revision)
  assert.deepEqual({ stock: updated.attributes.stock, sku: updated.attributes.sku }, { stock: 7, sku: 'LMP-9' })
  const again = body(await put(seller.user, { reorderLevel: 2 }), 200)
  assert.deepEqual([again.attributes.stock, again.attributes.reorderLevel], [7, 2])
  assert.equal(body(await get('/approvals/' + hold.id, buyer.user), 200).status, 'pending')
  body(await put(other.user, { stock: 1 }), 404)
  body(await put(seller.agent, { stock: 1 }), 403)
  body(await put(seller.user, { stock: -1 }), 400)
})
