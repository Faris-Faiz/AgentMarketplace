import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { buildApp } from '../src/app.ts'
import { db, hash } from '../src/shared.ts'

test('meetup selection, booking races, retries and participant access', async t => {
  const app = await buildApp()
  t.after(() => app.close())
  const fixtureTime = Date.now()
  const timeAt = (hours: number) => new Date(fixtureTime + hours * 3_600_000).toISOString()
  const expiresAt = timeAt(1)

  function account(role: 'buyer' | 'seller') {
    const id = randomUUID()
    db.query('INSERT INTO accounts (id, role, display_name) VALUES ($1, $2, $2)', [id, role])
    const session = randomBytes(32).toString('base64url')
    const agent = randomBytes(32).toString('base64url')
    db.query(`INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at)
      VALUES ($1, $3, 'user', '[]', $5), ($2, $3, 'agent', $4, $5)`,
    [hash(session), hash(agent), id, JSON.stringify(['deals:read', 'deals:write', 'meetups:read', 'meetup-options:write']), expiresAt])
    return { id, session: `Session ${session}`, agent: `Bearer ${agent}` }
  }

  const buyerA = account('buyer')
  const buyerB = account('buyer')
  const seller = account('seller')
  const outsider = account('seller')

  function deal(buyerId: string) {
    const { rows: [listing] } = db.query<{ id: string }>(`INSERT INTO listings
      (seller_id, title, asking_minor, floor_minor, status)
      VALUES ($1, 'Fixture item', 10000, 5000, 'sold') RETURNING id`, [seller.id])
    const { rows: [request] } = db.query<{ id: string }>(`INSERT INTO buyer_requests (buyer_id, budget_minor)
      VALUES ($1, 12000) RETURNING id`, [buyerId])
    const { rows: [negotiation] } = db.query<{ id: string }>(`INSERT INTO negotiations
      (buyer_request_id, listing_id, buyer_id, seller_id, status, revision)
      VALUES ($1, $2, $3, $4, 'agreed', 1) RETURNING id`, [request.id, listing.id, buyerId, seller.id])
    const { rows: [offer] } = db.query<{ id: string }>(`INSERT INTO offers
      (negotiation_id, revision, kind, amount_minor, currency, listing_revision, item_title, conditions, expires_at)
      VALUES ($1, 1, 'firm', 8000, 'MYR', 1, 'Fixture item', 'Payment at meetup', $2) RETURNING id`,
    [negotiation.id, expiresAt])
    const { rows: [approval] } = db.query<{ id: string }>(`INSERT INTO approvals
      (offer_id, listing_id, status, decided_at, decision_source)
      VALUES ($1, $2, 'approved', $3, 'app') RETURNING id`, [offer.id, listing.id, timeAt(0)])
    const { rows: [row] } = db.query<{ id: string }>(`INSERT INTO deals
      (buyer_id, seller_id, listing_id, offer_id, approval_id) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [buyerId, seller.id, listing.id, offer.id, approval.id])
    return row.id
  }

  const venue = 'Hall, bay; 2\\A\r\nEND:VEVENT\n' + '会合'.repeat(30)
  const timeZone = 'Pacific/Auckland'
  function slot(sellerId: string, start = 24) {
    const id = randomUUID()
    db.query(`INSERT INTO slots (id, seller_id, venue, starts_at, ends_at, time_zone)
      VALUES ($1, $2, $3, $4, $5, $6)`, [id, sellerId, venue, timeAt(start), timeAt(start + 1), timeZone])
    return id
  }

  const [dealA, dealB, dealC] = [deal(buyerA.id), deal(buyerB.id), deal(buyerA.id)]
  const [slotA, slotB, slotC, foreignSlot] = [slot(seller.id), slot(seller.id), slot(seller.id, 23), slot(outsider.id)]

  function send(method: 'GET' | 'POST' | 'PATCH', url: string, authorization?: string,
    payload?: Record<string, unknown>, key = randomUUID()) {
    return app.inject({
      method, url, payload,
      headers: { 'idempotency-key': key, ...(authorization ? { authorization } : {}) },
    })
  }

  const optionsUrl = (id: string) => `/v1/deals/${id}/meetup-options`
  const bookingUrl = (id: string) => `/v1/deals/${id}/meetups`
  const propose = (id: string, slotIds: string[], authorization = seller.agent, expiry = expiresAt) =>
    send('POST', optionsUrl(id), authorization, { slotIds, expiresAt: expiry })
  const book = (id: string, slotId: string, authorization: string, key?: ReturnType<typeof randomUUID>) =>
    send('POST', bookingUrl(id), authorization, { slotId }, key)
  const expectStatus = (response: Awaited<ReturnType<typeof send>>, status: number) =>
    assert.equal(response.statusCode, status, response.body)

  expectStatus(await propose(dealA, [slotA], seller.session), 403)
  expectStatus(await propose(dealA, [slotA], outsider.agent), 404)
  expectStatus(await propose(dealA, [slotA], seller.agent, new Date(0).toISOString()), 410)
  expectStatus(await propose(dealA, [slotA], seller.agent, timeAt(7).replace('Z', '+08:00')), 410)
  expectStatus(await propose(dealA, [slotA], seller.agent, expiresAt.slice(0, -1)), 400)
  const sortedSlots = [slotC, ...[slotA, slotB].sort()]
  const proposed = await propose(dealA.toUpperCase(), [...sortedSlots.toReversed(), slotA.toUpperCase()],
    seller.agent, timeAt(9).replace('Z', '+08:00'))
  expectStatus(proposed, 201)
  assert.equal(proposed.json().dealId, dealA)
  assert.equal(proposed.json().expiresAt, expiresAt)
  assert.deepEqual(proposed.json().slotIds, sortedSlots)
  assert.deepEqual(proposed.json().slots[0], { slotId: slotC, venue, timeZone, startsAt: timeAt(23), endsAt: timeAt(24) })
  assert.deepEqual((await send('GET', optionsUrl(dealA), buyerA.agent)).json(), proposed.json())
  expectStatus(await propose(dealA.toUpperCase(), [slotA]), 201)
  expectStatus(await propose(dealA, [slotB, foreignSlot]), 409)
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
  const race = await Promise.all(contenders.map(entry => book(entry.dealId, slotA.toUpperCase(), entry.buyer.session, entry.key)))
  assert.deepEqual(race.map(response => response.statusCode).sort(), [201, 409], race.map(r => r.body).join('\n'))
  const winningIndex = race.findIndex(response => response.statusCode === 201)
  const winner = contenders[winningIndex]
  const loser = contenders[1 - winningIndex]
  const confirmed = race[winningIndex].json()
  assert.equal(confirmed.dealId, winner.dealId)
  const replay = await book(winner.dealId, slotA.toUpperCase(), winner.buyer.session, winner.key)
  expectStatus(replay, 201)
  assert.deepEqual(replay.json(), confirmed)
  expectStatus(await book(winner.dealId, slotB, winner.buyer.session, winner.key), 409)

  const meetupUrl = `/v1/meetups/${confirmed.id}`
  const sellerRead = await send('GET', meetupUrl, seller.session)
  expectStatus(sellerRead, 200)
  assert.equal(sellerRead.json().slotId, slotA)
  assert.equal(sellerRead.json().startsAt, timeAt(24))
  assert.equal(sellerRead.json().endsAt, timeAt(25))
  assert.equal(sellerRead.json().timeZone, timeZone)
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
    assert.ok(unfolded.includes(`DTSTART:${timeAt(24).replace(/[-:]|\.\d{3}/g, '')}\r\n`))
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
  assert.equal(new Date(marked.json().readAt).toISOString(), marked.json().readAt)
  const markedAgain = await send('PATCH', `/v1/notifications/${notice.id.toUpperCase()}`,
    seller.session, { read: true })
  expectStatus(markedAgain, 200)
  assert.deepEqual(markedAgain.json(), marked.json())
  db.query('UPDATE notifications SET created_at = $1 WHERE id = $2', [timeAt(-1), notice.id])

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
  const sellerNotices = (await inbox(seller.session)).json().items
  assert.equal(sellerNotices.length, 2)
  assert.equal(sellerNotices[0].kind, 'meetup.canceled')
  assert.equal(sellerNotices[1].id, notice.id)
  const sellerPage = (await inbox(seller.session, '?limit=1')).json()
  assert.deepEqual(sellerPage, { items: [sellerNotices[0]], nextCursor: sellerNotices[0].id })
  assert.deepEqual((await inbox(seller.session, `?limit=1&cursor=${sellerPage.nextCursor.toUpperCase()}`)).json(),
    { items: [sellerNotices[1]], nextCursor: null })
  assert.equal((await inbox(winner.buyer.session)).json().items[0].kind, 'meetup.canceled')
  const { rows: jobs } = db.query<{ user_id: string; booking_version: number; event_id: string; action: string }>(
    `SELECT user_id, booking_version, event_id, action FROM meetup_calendar_outbox
     WHERE meetup_id = $1 ORDER BY booking_version, user_id`, [confirmed.id],
  )
  assert.equal(jobs.length, 4)
  assert.deepEqual(jobs.map(job => [job.booking_version, job.action]), [
    [1, 'upsert'], [1, 'upsert'], [2, 'cancel'], [2, 'cancel'],
  ])
  assert.deepEqual(jobs.slice(0, 2).map(job => job.user_id), [seller.id, winner.buyer.id].sort())
  assert.deepEqual(jobs.slice(0, 2).map(job => job.event_id), jobs.slice(2).map(job => job.event_id))
  const reopenedKey = randomUUID()
  const concurrentRetry = await Promise.all([
    book(loser.dealId, slotA, loser.buyer.session, reopenedKey),
    book(loser.dealId, slotA, loser.buyer.session, reopenedKey),
  ])
  for (const response of concurrentRetry) expectStatus(response, 201)
  assert.equal(concurrentRetry[0].body, concurrentRetry[1].body)

  expectStatus(await propose(dealC, [slotB, slotC]), 201)
  db.query(`UPDATE meetup_options SET expires_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE deal_id = $1 AND slot_id = $2`, [dealC, slotB])
  assert.deepEqual((await send('GET', optionsUrl(dealC), buyerA.session)).json().slotIds, [slotC])
  expectStatus(await book(dealC, slotB, buyerA.session), 410)
  db.query("UPDATE slots SET venue = 'New venue' WHERE id = $1", [slotC])
  expectStatus(await book(dealC, slotC, buyerA.session), 409)
  expectStatus(await propose(dealC, [slotB, slotC]), 201)
  const sameDeal = await Promise.all([book(dealC, slotB, buyerA.session), book(dealC, slotC, buyerA.session)])
  assert.deepEqual(sameDeal.map(response => response.statusCode).sort(), [201, 409], sameDeal.map(r => r.body).join('\n'))
})
