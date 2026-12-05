import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { buildApp } from '../src/app.ts'
import { db, hash, tx } from '../src/shared.ts'

test('catalog ownership, scopes, sold listings and atomic idempotency', async t => {
  const app = await buildApp()
  const buyer = randomUUID()
  const seller = randomUUID()
  const sellerAgent = randomUUID()
  const title = `Test standing lamp ${randomUUID()}`
  const tokens = Array.from({ length: 3 }, () => randomBytes(32).toString('base64url'))
  t.after(() => app.close())
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
  await tx(async client => {
    await client.query("INSERT INTO accounts (id, role, display_name) VALUES ($1, 'buyer', 'Buyer'), ($2, 'seller', 'Seller')",
      [buyer, seller])
    await client.query("INSERT INTO agents (id, user_id, name) VALUES ($1, $2, 'Seller helper')", [sellerAgent, seller])
    await client.query(`INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at) VALUES
      ($1, $4, 'user', '[]', $6), ($2, $5, 'user', '[]', $6),
      ($3, $4, 'agent', '["listings:read","buyer-requests:read","me:reader"]', $6)`,
    [...tokens.map(hash), buyer, seller, expiresAt])
  })

  app.post('/v1/check-serialization-rollback', {
    schema: { response: { 200: z.object({ id: z.uuid() }) } },
  }, async () => {
    await tx(client => client.query("UPDATE accounts SET display_name = 'Changed' WHERE id = $1", [buyer]))
    return { id: 'invalid' }
  })

  const buyerSession = { cookie: `marketplace_session=${tokens[0]}` }
  const sellerSession = { authorization: `Session ${tokens[1]}` }
  const buyerAgent = { authorization: `Bearer ${tokens[2]}` }
  assert.equal((await app.inject('/v1/listings')).statusCode, 401)
  assert.equal((await app.inject({ url: '/v1/me', headers: { authorization: `Bearer ${tokens[0]}` } })).statusCode, 401)
  const wrongScope = await app.inject({ url: '/v1/me', headers: buyerAgent })
  assert.equal(wrongScope.statusCode, 403)
  assert.equal(wrongScope.json().code, 'INSUFFICIENT_SCOPE')
  const me = await app.inject({ url: '/v1/me', headers: buyerSession })
  assert.equal(me.json().userId, buyer)

  const draftInput = {
    method: 'POST' as const, url: '/v1/listings',
    headers: { ...sellerSession, 'idempotency-key': 'new-listing' },
    payload: { title, agentId: sellerAgent, askingMinor: 14_000, floorMinor: 11_500, attributes: { working: true } },
  }
  const noKey = await app.inject({ ...draftInput, headers: sellerSession })
  assert.equal(noKey.statusCode, 400)
  const invalid = await app.inject({ ...draftInput, payload: { ...draftInput.payload, floorMinor: 15_000 } })
  assert.equal(invalid.statusCode, 400)
  const [created, replayed] = await Promise.all([app.inject(draftInput), app.inject(draftInput)])
  assert.equal(created.statusCode, 201, created.body)
  assert.equal(replayed.statusCode, 201, replayed.body)
  assert.equal(created.body, replayed.body)
  assert.equal((await db.query('SELECT id FROM listings WHERE seller_id = $1', [seller])).rowCount, 1)
  assert.equal((await app.inject({ ...draftInput, payload: { ...draftInput.payload, title: 'Other' } })).statusCode, 409)
  const listing = created.json()
  const listingUrl = `/v1/listings/${listing.id}`
  assert.equal((await app.inject({ url: listingUrl, headers: buyerAgent })).statusCode, 404)
  const published = await app.inject({
    method: 'POST', url: `${listingUrl}/publish`, headers: { ...sellerSession, 'idempotency-key': 'publish' },
    payload: { expectedRevision: listing.revision },
  })
  assert.equal(published.statusCode, 200, published.body)
  assert.equal(published.json().revision, 2)
  const shopperListing = await app.inject({ url: listingUrl, headers: buyerAgent })
  assert.equal(shopperListing.statusCode, 200, shopperListing.body)
  assert.equal(shopperListing.json().floorMinor, undefined)
  assert.equal(shopperListing.json().sellerAgentId, sellerAgent)

  const request = await app.inject({
    method: 'POST', url: '/v1/buyer-requests', headers: { ...buyerSession, 'idempotency-key': 'new-search' },
    payload: { query: title, budgetMinor: 14_900, currency: 'MYR', attributes: { working: true } },
  })
  assert.equal(request.statusCode, 201, request.body)
  const matches = { url: `/v1/buyer-requests/${request.json().id}/matches`, headers: buyerAgent }
  assert.deepEqual((await app.inject(matches)).json().items.map((item: { id: string }) => item.id), [listing.id])
  assert.equal((await app.inject({ ...matches, headers: sellerSession })).statusCode, 403)

  db.query('UPDATE buyer_requests SET attributes = $1 WHERE id = $2',
    [JSON.stringify({ working: 1 }), request.json().id])
  assert.deepEqual((await app.inject(matches)).json().items, [])
  db.query('UPDATE buyer_requests SET attributes = $1 WHERE id = $2',
    [JSON.stringify({ shade: 'white' }), request.json().id])
  assert.deepEqual((await app.inject(matches)).json().items.map((item: { id: string }) => item.id), [listing.id])

  await db.query("UPDATE listings SET status = 'sold', revision = revision + 1 WHERE id = $1", [listing.id])
  assert.deepEqual((await app.inject(matches)).json().items, [])
  assert.deepEqual((await app.inject({
    url: `/v1/listings?query=${encodeURIComponent(title)}`, headers: buyerAgent,
  })).json().items, [])
  const changed = await app.inject({
    method: 'PATCH', url: listingUrl, headers: { ...sellerSession, 'idempotency-key': 'edit-sold' },
    payload: { expectedRevision: 3, title: 'Cannot edit sold listing' },
  })
  assert.equal(changed.statusCode, 409, changed.body)

  const startsAt = new Date(Date.now() + 60 * 60_000).toISOString()
  const endsAt = new Date(Date.now() + 90 * 60_000).toISOString()
  const localStart = new Date(Date.parse(startsAt) + 8 * 3_600_000).toISOString().replace('Z', '+08:00')
  const slot = await app.inject({
    method: 'POST', url: `/v1/agents/${sellerAgent}/meetup-slots`,
    headers: { ...sellerSession, 'idempotency-key': 'new-slot' },
    payload: { venue: 'KL Sentral', startsAt: localStart, endsAt, timeZone: 'Asia/Kuala_Lumpur' },
  })
  assert.equal(slot.statusCode, 201, slot.body)
  assert.equal(slot.json().startsAt, startsAt)
  assert.equal(slot.json().sellerId, seller)

  const serialization = await app.inject({
    method: 'POST', url: '/v1/check-serialization-rollback',
    headers: { ...buyerSession, 'idempotency-key': 'failed-response' },
  })
  assert.equal(serialization.statusCode, 500)
  assert.equal((await app.inject({ url: '/v1/me', headers: buyerSession })).json().displayName, 'Buyer')
  assert.equal((await db.query("SELECT key FROM idempotency_records WHERE user_id = $1 AND key = 'failed-response'", [buyer])).rowCount, 0)

  const spec = await app.inject('/openapi.json')
  assert.equal(spec.statusCode, 200, spec.body)
  const paths = spec.json().paths
  assert.ok(paths['/v1/listings'].post.parameters.some((parameter: { name: string }) => parameter.name === 'idempotency-key'))
  assert.ok(paths['/v1/negotiations'].post)
  assert.ok(paths['/v1/deals/{id}/meetups'].post)
})

test('a disconnected writer rolls back and concurrent readers see only committed data', { timeout: 10_000 }, async t => {
  const app = await buildApp()
  t.after(() => app.close())
  const user = randomUUID()
  const token = randomBytes(32).toString('base64url')
  db.query("INSERT INTO accounts (id, role, display_name) VALUES ($1, 'buyer', 'Before')", [user])
  db.query(`INSERT INTO credentials (user_id, token_hash, kind, expires_at)
    VALUES ($1, $2, 'user', strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 hour'))`, [user, hash(token)])
  const entered = Promise.withResolvers<void>()
  const closed = Promise.withResolvers<void>()
  const resumed = Promise.withResolvers<void>()
  app.post('/v1/check-disconnect', async (_request, reply) => {
    reply.raw.once('close', closed.resolve)
    await tx(async client => {
      client.query("UPDATE accounts SET display_name = 'During' WHERE id = $1", [user])
      entered.resolve()
      await closed.promise
      try {
        await tx(nested => nested.query("UPDATE accounts SET display_name = 'After' WHERE id = $1", [user]))
      } finally {
        resumed.resolve()
      }
    })
    return { ok: true }
  })
  const base = await app.listen({ port: 0, host: '127.0.0.1' })
  const abort = new AbortController()
  const headers = { authorization: `Session ${token}`, 'idempotency-key': 'drop' }
  const request = fetch(`${base}/v1/check-disconnect`, { method: 'POST', headers, signal: abort.signal })
  try {
    await entered.promise
    assert.equal((await app.inject({ url: '/v1/me', headers })).json().displayName, 'Before')
  } finally {
    abort.abort()
    await assert.rejects(request, { name: 'AbortError' })
  }
  await resumed.promise
  assert.equal((await app.inject({ url: '/v1/me', headers })).json().displayName, 'Before')
  assert.equal(db.query('SELECT key FROM idempotency_records WHERE user_id = $1', [user]).rowCount, 0)
})
