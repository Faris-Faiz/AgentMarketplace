import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'

const schema = 'test_transactions_' + randomUUID().replaceAll('-', '')
const url = new URL(process.env.DATABASE_URL ??
  `postgresql://marketplace:marketplace@127.0.0.1:${process.env.MARKETPLACE_DB_PORT ?? 55432}/marketplace`)
const admin = new pg.Pool({ connectionString: url.href })
url.searchParams.set('options', '-c search_path=' + schema)
process.env.DATABASE_URL = url.href
const { db, hash } = await import('../src/shared.ts')
const { demoAgentScopes } = await import('../src/auth.ts')
const { buildApp } = await import('../src/app.ts')
let app: Awaited<ReturnType<typeof buildApp>>

async function identity(role: 'seller' | 'buyer') {
  const { rows: [user] } = await db.query('INSERT INTO accounts (role, display_name) VALUES ($1, $1) RETURNING id', [role])
  const session = randomBytes(32).toString('base64url')
  const bearer = randomBytes(32).toString('base64url')
  await db.query(`INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at) VALUES
    ($1, $2, 'user', '{}', now() + interval '1 day'), ($3, $2, 'agent', $4, now() + interval '1 day')`,
  [hash(session), user.id, hash(bearer), demoAgentScopes[role]])
  return { id: user.id, user: 'Session ' + session, agent: 'Bearer ' + bearer }
}

type Identity = Awaited<ReturnType<typeof identity>>

function post(path: string, authorization: string, payload: object, key: string = randomUUID()) {
  return app.inject({ method: 'POST', url: '/v1' + path, headers: { authorization, 'idempotency-key': key }, payload })
}
function get(path: string, authorization: string) {
  return app.inject({ method: 'GET', url: '/v1' + path, headers: { authorization } })
}
function body(response: { statusCode: number, body: string, json: () => any }, status: number) {
  assert.equal(response.statusCode, status, response.body)
  return response.json()
}

before(async () => {
  await admin.query(`CREATE SCHEMA "${schema}"`)
  const dir = new URL('../migrations/', import.meta.url)
  for (const file of (await readdir(dir)).filter(file => file.endsWith('.sql')).sort()) {
    await db.query(await readFile(new URL(file, dir), 'utf8'))
  }
  app = await buildApp()
})

after(async () => {
  await app?.close()
  await db.end()
  try { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`) }
  finally { await admin.end() }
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

test('two reservations contend for one locked item, decline releases it, and retried yes creates one deal', async () => {
  const [seller, a, b] = await Promise.all([identity('seller'), identity('buyer'), identity('buyer')])
  const listingId = await listing(seller)
  const buyers = [a, b]
  const negotiations = await Promise.all(buyers.map(buyer => negotiate(listingId, buyer)))
  const offers = await Promise.all(negotiations.map(async n => body(await firm(n.id, seller), 201)))

  // Hold the item until both requests are actually waiting in PostgreSQL.
  const lock = await db.connect()
  let pending
  try {
    await lock.query('BEGIN')
    await lock.query('SELECT id FROM listings WHERE id = $1 FOR UPDATE', [listingId])
    const { rows: [{ pid }] } = await lock.query('SELECT pg_backend_pid() AS pid')
    pending = Promise.all(buyers.map((buyer, i) => reserve(offers[i], buyer)))
    const deadline = Date.now() + 10000
    while (true) {
      const { rows: [waiters] } = await db.query(`WITH RECURSIVE blocked(pid) AS (
        SELECT $1::int UNION SELECT s.pid FROM pg_stat_activity s JOIN blocked b
        ON b.pid = ANY(pg_blocking_pids(s.pid))
      ) SELECT count(*)::int AS count FROM blocked WHERE pid <> $1`, [pid])
      if (waiters.count >= 2) break
      assert.ok(Date.now() < deadline, 'both reservation transactions must reach the item lock')
      await delay(10)
    }
  } finally {
    await lock.query('ROLLBACK')
    lock.release()
  }
  const responses = await pending
  assert.deepEqual(responses.map(r => r.statusCode).sort(), [201, 409])
  const winner = responses.findIndex(r => r.statusCode === 201)
  const loser = 1 - winner
  const first = responses[winner].json()
  assert.equal((await decide(first.id, buyers[winner].agent, 1)).statusCode, 403)
  assert.equal((await decide(first.id, buyers[loser].user, 1)).statusCode, 404)
  assert.equal(body(await decide(first.id, buyers[winner].user, 1, 'no'), 200).status, 'declined')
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
  const results = await Promise.all([key, key, randomUUID()].map(k => decide(hold.id, approvedBy, 1, 'yes', k)))
  const [accepted, retry, duplicate] = results.map(r => body(r, 200))
  assert.equal(accepted.status, 'approved')
  assert.ok(accepted.dealId)
  assert.equal(accepted.decisionSource, 'app')
  assert.ok(accepted.decidedAt)
  assert.deepEqual(retry, accepted)
  assert.deepEqual(duplicate, accepted)
  assert.equal((await decide(hold.id, approvedBy, 1, 'no')).statusCode, 409)
  assert.equal((await db.query('SELECT id FROM deals WHERE listing_id = $1', [listingId])).rowCount, 1)
  assert.equal((await db.query('SELECT status FROM listings WHERE id = $1', [listingId])).rows[0].status, 'sold')
  for (const auth of [seller.agent, approvedBy]) {
    const deal = body(await get('/deals/' + accepted.dealId, auth), 200)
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
  await db.query("UPDATE offers SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [rivalOffer.id])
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
  const withinBudget = body(await firm(n.id, seller, 2), 201)
  const hold = body(await reserve(withinBudget, buyer), 201)
  assert.equal((await get('/approvals/' + hold.id, seller.user)).statusCode, 404)
  assert.equal((await get('/approvals/' + hold.id, outsider.agent)).statusCode, 404)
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
  await db.query("UPDATE credentials SET scopes = array_append(scopes, 'workspace:read') WHERE kind = 'agent' AND user_id IN ($1, $2)", [buyer.id, seller.id])
  for (const token of [buyer.agent, seller.agent]) {
    assert.equal(body(await get('/workspace', token), 403).code, 'FORBIDDEN')
  }
  assert.equal((await app.inject({ url: '/v1/workspace' })).statusCode, 401)
  assert.equal((await get('/workspace?userId=' + buyer.id, otherBuyer.user)).statusCode, 400)
})

test('workspace caps seller listings with a stable order', async () => {
  const seller = await identity('seller')
  const { rows } = await db.query(`INSERT INTO listings (seller_id, title, asking_minor, floor_minor)
    SELECT $1, 'Desk lamp', 100, 80 FROM generate_series(1, 51) RETURNING id`, [seller.id])
  const summary = body(await get('/workspace', seller.user), 200)
  assert.deepEqual(summary.listings.map((l: { id: string }) => l.id), rows.map(l => l.id).sort().slice(0, 50))
})
