import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { test } from 'node:test'
import pg from 'pg'

test('meetup selection, booking races, retries and participant access', async t => {
  const url = new URL(process.env.DATABASE_URL ??
    `postgresql://marketplace:marketplace@127.0.0.1:${process.env.MARKETPLACE_DB_PORT ?? 55432}/marketplace`)
  const admin = new pg.Pool({ connectionString: url.href })
  const schema = `meetup_test_${randomUUID().replaceAll('-', '')}`
  await admin.query(`CREATE SCHEMA ${schema}`)
  url.searchParams.set('options', `-c search_path=${schema},public`)
  process.env.DATABASE_URL = url.href
  const { db, hash } = await import('../src/shared.ts')
  t.after(async () => {
    try {
      await db.end()
      await admin.query(`DROP SCHEMA ${schema} CASCADE`)
    } finally {
      await admin.end()
    }
  })

  const migrations = new URL('../migrations/', import.meta.url)
  for (const file of (await readdir(migrations)).filter(name => /^\d+.*\.sql$/.test(name)).sort()) {
    await db.query(await readFile(new URL(file, migrations), 'utf8'))
  }
  const { buildApp } = await import('../src/app.ts')
  const app = await buildApp()
  t.after(() => app.close())

  async function account(role: 'buyer' | 'seller') {
    const id = randomUUID()
    await db.query('INSERT INTO accounts (id, role, display_name) VALUES ($1, $2, $2)', [id, role])
    const session = randomBytes(32).toString('base64url')
    const agent = randomBytes(32).toString('base64url')
    await db.query(`INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at)
      VALUES ($1, $3, 'user', '{}', now() + interval '1 hour'),
             ($2, $3, 'agent', $4, now() + interval '1 hour')`,
    [hash(session), hash(agent), id, ['deals:read', 'deals:write', 'meetups:read', 'meetup-options:write']])
    return { id, session: `Session ${session}`, agent: `Bearer ${agent}` }
  }

  const [buyerA, buyerB, seller, outsider] = await Promise.all([
    account('buyer'), account('buyer'), account('seller'), account('seller'),
  ])

  async function deal(buyerId: string) {
    const { rows: [row] } = await db.query<{ id: string }>(`WITH listing AS (
      INSERT INTO listings (seller_id, title, asking_minor, floor_minor, status)
      VALUES ($2, 'Fixture item', 10000, 5000, 'sold') RETURNING id
    ), buyer_request AS (
      INSERT INTO buyer_requests (buyer_id, budget_minor) VALUES ($1, 12000) RETURNING id
    ), negotiation AS (
      INSERT INTO negotiations (buyer_request_id, listing_id, buyer_id, seller_id, status, revision)
      SELECT buyer_request.id, listing.id, $1, $2, 'agreed', 1 FROM buyer_request, listing RETURNING id
    ), offer AS (
      INSERT INTO offers (negotiation_id, revision, kind, amount_minor, currency,
                          listing_revision, item_title, conditions, expires_at)
      SELECT id, 1, 'firm', 8000, 'MYR', 1, 'Fixture item', 'Payment at meetup', now() + interval '1 hour'
      FROM negotiation RETURNING id
    ), approval AS (
      INSERT INTO approvals (offer_id, listing_id, status, decided_at, decision_source)
      SELECT offer.id, listing.id, 'approved', now(), 'app' FROM offer, listing RETURNING id
    )
    INSERT INTO deals (buyer_id, seller_id, listing_id, offer_id, approval_id)
    SELECT $1, $2, listing.id, offer.id, approval.id FROM listing, offer, approval RETURNING id`, [buyerId, seller.id])
    return row.id
  }

  async function slot(sellerId: string) {
    const id = randomUUID()
    const venue = 'Hall, bay; 2\\A\r\nEND:VEVENT\n' + '会合'.repeat(30)
    await db.query(`INSERT INTO slots (id, seller_id, venue, starts_at, ends_at)
      VALUES ($1, $2, $3, now() + interval '1 day', now() + interval '25 hours')`, [id, sellerId, venue])
    return id
  }

  const [dealA, dealB, dealC, slotA, slotB, slotC, foreignSlot] = await Promise.all([
    deal(buyerA.id), deal(buyerB.id), deal(buyerA.id), slot(seller.id), slot(seller.id), slot(seller.id), slot(outsider.id),
  ])

  function send(method: 'GET' | 'POST' | 'PATCH', url: string, authorization?: string,
    payload?: Record<string, unknown>, key = randomUUID()) {
    return app.inject({
      method, url, payload,
      headers: { 'idempotency-key': key, ...(authorization ? { authorization } : {}) },
    })
  }

  const optionsUrl = (id: string) => `/v1/deals/${id}/meetup-options`
  const bookingUrl = (id: string) => `/v1/deals/${id}/meetups`
  const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString()
  const propose = (id: string, slotIds: string[], authorization = seller.agent, expiry = expiresAt) =>
    send('POST', optionsUrl(id), authorization, { slotIds, expiresAt: expiry })
  const book = (id: string, slotId: string, authorization: string, key?: ReturnType<typeof randomUUID>) =>
    send('POST', bookingUrl(id), authorization, { slotId }, key)
  const expectStatus = (response: Awaited<ReturnType<typeof send>>, status: number) =>
    assert.equal(response.statusCode, status, response.body)

  expectStatus(await propose(dealA, [slotA], seller.session), 403)
  expectStatus(await propose(dealA, [slotA], outsider.agent), 404)
  expectStatus(await propose(dealA, [slotA], seller.agent, new Date(0).toISOString()), 410)
  expectStatus(await propose(dealA, [slotA]), 201)
  expectStatus(await propose(dealA, [foreignSlot]), 409)
  assert.deepEqual((await send('GET', optionsUrl(dealA), buyerA.agent)).json().slotIds, [slotA])
  expectStatus(await send('GET', optionsUrl(dealA), buyerB.session), 404)
  expectStatus(await book(dealA, slotB, buyerA.session), 409)
  expectStatus(await book(dealA, slotA, buyerA.agent), 403)
  expectStatus(await book(dealB, slotA, buyerA.session), 404)

  expectStatus(await propose(dealB, [slotA]), 201)
  const contenders = [
    { dealId: dealA, buyer: buyerA, key: randomUUID() },
    { dealId: dealB, buyer: buyerB, key: randomUUID() },
  ]
  const race = await Promise.all(contenders.map(entry => book(entry.dealId, slotA, entry.buyer.session, entry.key)))
  assert.deepEqual(race.map(response => response.statusCode).sort(), [201, 409], race.map(r => r.body).join('\n'))
  const winningIndex = race.findIndex(response => response.statusCode === 201)
  const winner = contenders[winningIndex]
  const loser = contenders[1 - winningIndex]
  const confirmed = race[winningIndex].json()
  const replay = await book(winner.dealId, slotA, winner.buyer.session, winner.key)
  expectStatus(replay, 201)
  assert.deepEqual(replay.json(), confirmed)
  expectStatus(await book(winner.dealId, slotB, winner.buyer.session, winner.key), 409)

  const meetupUrl = `/v1/meetups/${confirmed.id}`
  const sellerRead = await send('GET', meetupUrl, seller.session)
  expectStatus(sellerRead, 200)
  assert.equal(sellerRead.json().slotId, slotA)
  assert.notEqual(sellerRead.json().calendarEventId, confirmed.calendarEventId)
  const dealRead = await send('GET', `/v1/deals/${winner.dealId}`, winner.buyer.session)
  expectStatus(dealRead, 200)
  const workspaceDeal = async () => {
    const response = await send('GET', '/v1/workspace', winner.buyer.session)
    expectStatus(response, 200)
    return response.json().deals.find((d: { id: string }) => d.id === winner.dealId)
  }
  assert.equal((await workspaceDeal()).meetupId, confirmed.id)
  assert.equal(dealRead.json().meetupId, confirmed.id)
  assert.equal(dealRead.json().calendarSyncStatus, 'pending')
  expectStatus(await send('GET', meetupUrl, loser.buyer.session), 404)
  expectStatus(await send('GET', `${meetupUrl}/calendar.ics`), 401)
  expectStatus(await send('GET', `${meetupUrl}/calendar.ics`, outsider.session), 404)
  for (const [session, eventId] of [
    [seller.session, sellerRead.json().calendarEventId],
    [winner.buyer.session, confirmed.calendarEventId],
  ]) {
    const calendar = await send('GET', `${meetupUrl}/calendar.ics`, session)
    expectStatus(calendar, 200)
    assert.match(calendar.headers['content-type'] as string, /^text\/calendar/)
    const unfolded = calendar.body.replaceAll('\r\n ', '')
    assert.match(unfolded, new RegExp(`UID:${eventId}@marketplace\\r\\n`))
    assert.ok(unfolded.includes('LOCATION:Hall\\, bay\\; 2\\\\A\\nEND:VEVENT\\n'))
    assert.ok(calendar.body.split('\r\n').every(line => Buffer.byteLength(line) <= 75))
  }

  const inbox = (authorization: string, query = '') => send('GET', `/v1/notifications${query}`, authorization)
  const initialInbox = await inbox(seller.session)
  expectStatus(initialInbox, 200)
  const [notice] = initialInbox.json().items
  assert.equal(initialInbox.json().items.length, 1)
  assert.equal(notice.unread, true)
  assert.equal(notice.meetupId, confirmed.id)
  const noticeUrl = `/v1/notifications/${notice.id}`
  expectStatus(await send('PATCH', noticeUrl, winner.buyer.session, { read: true }), 404)
  const marked = await send('PATCH', noticeUrl, seller.session, { read: true })
  expectStatus(marked, 200)
  assert.equal(marked.json().unread, false)
  assert.ok(marked.json().readAt)

  const cancelUrl = `${meetupUrl}/cancel`
  const canceled = { reason: 'Schedule changed', version: 1 }
  expectStatus(await send('POST', cancelUrl, outsider.session, canceled), 404)
  expectStatus(await send('POST', cancelUrl, seller.session, { ...canceled, version: 9 }), 409)
  const cancelKey = randomUUID()
  const cancel = await send('POST', cancelUrl, seller.session, canceled, cancelKey)
  expectStatus(cancel, 200)
  assert.equal(cancel.json().bookingVersion, 2)
  assert.equal((await workspaceDeal()).meetupId, null)
  const cancelReplay = await send('POST', cancelUrl, seller.session, canceled, cancelKey)
  expectStatus(cancelReplay, 200)
  assert.deepEqual(cancelReplay.json(), cancel.json())
  const cancellationIcs = await send('GET', `${meetupUrl}/calendar.ics`, winner.buyer.session)
  assert.match(cancellationIcs.body.replaceAll('\r\n ', ''), new RegExp(`UID:${confirmed.calendarEventId}@marketplace\\r\\n`))
  assert.match(cancellationIcs.body, /SEQUENCE:1\r\nSTATUS:CANCELLED/)
  const sellerPage = (await inbox(seller.session, '?limit=1')).json()
  assert.equal(sellerPage.items[0].kind, 'meetup.canceled')
  assert.equal((await inbox(seller.session, `?limit=1&cursor=${sellerPage.nextCursor}`)).json().items[0].id, notice.id)
  assert.equal((await inbox(winner.buyer.session)).json().items[0].kind, 'meetup.canceled')
  const { rows: jobs } = await db.query(`SELECT user_id, booking_version, event_id, action
    FROM meetup_calendar_outbox WHERE meetup_id = $1 ORDER BY booking_version, user_id`, [confirmed.id])
  assert.equal(jobs.length, 4)
  assert.deepEqual(jobs.map(job => [job.booking_version, job.action]), [
    [1, 'upsert'], [1, 'upsert'], [2, 'cancel'], [2, 'cancel'],
  ])
  assert.deepEqual(jobs.slice(0, 2).map(job => job.event_id), jobs.slice(2).map(job => job.event_id))
  const reopenedKey = randomUUID()
  const concurrentRetry = await Promise.all([
    book(loser.dealId, slotA, loser.buyer.session, reopenedKey),
    book(loser.dealId, slotA, loser.buyer.session, reopenedKey),
  ])
  for (const response of concurrentRetry) expectStatus(response, 201)
  assert.equal(concurrentRetry[0].body, concurrentRetry[1].body)

  expectStatus(await propose(dealC, [slotB, slotC]), 201)
  await db.query('UPDATE meetup_options SET expires_at = now() WHERE deal_id = $1 AND slot_id = $2', [dealC, slotB])
  expectStatus(await book(dealC, slotB, buyerA.session), 410)
  await db.query("UPDATE slots SET venue = 'New venue' WHERE id = $1", [slotC])
  expectStatus(await book(dealC, slotC, buyerA.session), 409)
  expectStatus(await propose(dealC, [slotB, slotC]), 201)
  const sameDeal = await Promise.all([book(dealC, slotB, buyerA.session), book(dealC, slotC, buyerA.session)])
  assert.deepEqual(sameDeal.map(response => response.statusCode).sort(), [201, 409], sameDeal.map(r => r.body).join('\n'))
})
