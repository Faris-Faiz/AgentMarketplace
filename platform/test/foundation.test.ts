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
  t.after(async () => {
    await app.close()
    try {
      await tx(async client => {
        for (const [table, column] of [
          ['slots', 'seller_id'], ['listings', 'seller_id'], ['buyer_requests', 'buyer_id'],
          ['idempotency_records', 'user_id'], ['credentials', 'user_id'], ['agents', 'user_id'], ['accounts', 'id'],
        ]) {
          await client.query(`DELETE FROM ${table} WHERE ${column} IN ($1, $2)`, [buyer, seller])
        }
      })
    } finally {
      await db.end()
    }
  })
  await tx(async client => {
    await client.query("INSERT INTO accounts (id, role, display_name) VALUES ($1, 'buyer', 'Buyer'), ($2, 'seller', 'Seller')",
      [buyer, seller])
    await client.query("INSERT INTO agents (id, user_id, name) VALUES ($1, $2, 'Seller helper')", [sellerAgent, seller])
    await client.query(`INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at) VALUES
      ($1, $4, 'user', '{}', now() + interval '1 hour'), ($2, $5, 'user', '{}', now() + interval '1 hour'),
      ($3, $4, 'agent', '{listings:read,buyer-requests:read}', now() + interval '1 hour')`,
    [...tokens.map(hash), buyer, seller])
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
  assert.equal((await app.inject({ url: '/v1/me', headers: buyerAgent })).statusCode, 403)
  const me = await app.inject({ url: '/v1/me', headers: buyerSession })
  assert.equal(me.json().userId, buyer)

  const draftInput = {
    method: 'POST' as const, url: '/v1/listings',
    headers: { ...sellerSession, 'idempotency-key': 'new-listing' },
    payload: { title, agentId: sellerAgent, askingMinor: 14_000, floorMinor: 11_500 },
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

  const request = await app.inject({
    method: 'POST', url: '/v1/buyer-requests', headers: { ...buyerSession, 'idempotency-key': 'new-search' },
    payload: { query: title, budgetMinor: 14_900, currency: 'MYR' },
  })
  assert.equal(request.statusCode, 201, request.body)
  const matches = { url: `/v1/buyer-requests/${request.json().id}/matches`, headers: buyerAgent }
  assert.deepEqual((await app.inject(matches)).json().items.map((item: { id: string }) => item.id), [listing.id])
  assert.equal((await app.inject({ ...matches, headers: sellerSession })).statusCode, 403)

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
  const slot = await app.inject({
    method: 'POST', url: `/v1/agents/${sellerAgent}/meetup-slots`,
    headers: { ...sellerSession, 'idempotency-key': 'new-slot' },
    payload: { venue: 'KL Sentral', startsAt, endsAt, timeZone: 'Asia/Kuala_Lumpur' },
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
