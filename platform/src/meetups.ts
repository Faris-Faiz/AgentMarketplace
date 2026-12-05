import { z } from 'zod'
import { actor, db, fail, tx } from './shared.ts'
import type { Actor, App, DbClient } from './shared.ts'

const ids = z.object({ id: z.uuid() })
const slot = z.object({
  slotId: z.uuid(),
  venue: z.string(),
  timeZone: z.string(),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
})
const options = z.object({
  dealId: z.uuid(),
  slotIds: z.array(z.uuid()),
  slots: z.array(slot),
  expiresAt: z.iso.datetime().nullable(),
})
const meetup = slot.extend({
  id: z.uuid(),
  dealId: z.uuid(),
  status: z.enum(['confirmed', 'canceled']),
  bookingVersion: z.number().int(),
  cancelReason: z.string().nullable(),
  calendarEventId: z.string(),
  calendarSyncStatus: z.literal('pending'),
})
const notification = z.object({
  id: z.uuid(),
  meetupId: z.uuid(),
  kind: z.enum(['meetup.confirmed', 'meetup.canceled']),
  createdAt: z.iso.datetime(),
  readAt: z.iso.datetime().nullable(),
  unread: z.boolean(),
})

type Deal = { buyer_id: string; seller_id: string }
type SlotRow = { slot_id: string; venue: string; time_zone: string; starts_at: string; ends_at: string }
type OptionRow = SlotRow & { expires_at: string }
type MeetupRow = SlotRow & {
  id: string
  deal_id: string
  status: 'confirmed' | 'canceled'
  booking_version: number
  cancel_reason: string | null
  updated_at: string
}
type NotificationRow = {
  id: string
  meetup_id: string
  kind: 'meetup.confirmed' | 'meetup.canceled'
  created_at: string
  read_at: string | null
}

function requireParticipant(deal: Deal | undefined, who: Actor, label: string) {
  if (!deal || deal[who.role === 'buyer' ? 'buyer_id' : 'seller_id'] !== who.userId) {
    fail(404, 'NOT_FOUND', `${label} not found`)
  }
}

function loadDeal(connection: DbClient, id: string, who: Actor) {
  const { rows } = connection.query<Deal>(
    'SELECT buyer_id, seller_id FROM deals WHERE id = $1',
    [id],
  )
  const deal = rows[0]
  requireParticipant(deal, who, 'Deal')
  return deal
}

function loadMeetup(connection: DbClient, id: string, who: Actor) {
  const { rows } = connection.query<MeetupRow & Deal>(
    `SELECT m.*, d.buyer_id, d.seller_id FROM meetups m JOIN deals d ON d.id = m.deal_id
     WHERE m.id = $1`,
    [id],
  )
  const row = rows[0]
  requireParticipant(row, who, 'Meetup')
  return row
}

const utcNow = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"
const availableSlots = `
  s.starts_at > ${utcNow} AND s.ends_at > s.starts_at
  AND NOT EXISTS (SELECT 1 FROM meetups m WHERE m.slot_id = s.id AND m.status = 'confirmed')
`

function slotDetails(row: SlotRow) {
  return {
    slotId: row.slot_id,
    venue: row.venue,
    timeZone: row.time_zone,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
  }
}

function optionDetails(dealId: string, rows: OptionRow[]) {
  return {
    dealId,
    slotIds: rows.map(row => row.slot_id),
    slots: rows.map(slotDetails),
    expiresAt: rows[0]?.expires_at ?? null,
  }
}

function calendarEventId(meetupId: string, userId: string) {
  return `${meetupId}${userId}`.replaceAll('-', '')
}

function meetupDetails(row: MeetupRow, userId: string): z.infer<typeof meetup> {
  return {
    ...slotDetails(row),
    id: row.id,
    dealId: row.deal_id,
    status: row.status,
    bookingVersion: row.booking_version,
    cancelReason: row.cancel_reason,
    calendarEventId: calendarEventId(row.id, userId),
    calendarSyncStatus: 'pending',
  }
}

function inboxDetails(row: NotificationRow) {
  return {
    id: row.id,
    meetupId: row.meetup_id,
    kind: row.kind,
    createdAt: row.created_at,
    readAt: row.read_at,
    unread: row.read_at === null,
  }
}

function recordMeetupChange(client: DbClient, row: MeetupRow, deal: Deal) {
  const { id, booking_version: version, status } = row
  const participants = [deal.buyer_id, deal.seller_id]
  for (const userId of participants) {
    client.query(
      `INSERT INTO meetup_calendar_outbox (meetup_id, user_id, booking_version, event_id, action)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, userId, version, calendarEventId(id, userId), status === 'confirmed' ? 'upsert' : 'cancel'],
    )
  }
  for (const userId of status === 'confirmed' ? [deal.seller_id] : participants) {
    client.query('INSERT INTO notifications (meetup_id, user_id, kind) VALUES ($1, $2, $3)',
      [id, userId, `meetup.${status}`])
  }
}

function icsDate(date: string) {
  return date.replace(/[-:]|\.\d{3}/g, '')
}

function icsText(value: string) {
  return value.replaceAll('\\', '\\\\').replaceAll(/\r\n|\r|\n/g, '\\n')
    .replaceAll(',', '\\,').replaceAll(';', '\\;')
    .replaceAll(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
}

function foldCalendarLine(line: string) {
  let result = ''
  let bytes = 0
  for (const character of line) {
    const size = Buffer.byteLength(character)
    if (bytes + size > 75) {
      result += '\r\n '
      bytes = 1
    }
    result += character
    bytes += size
  }
  return result
}

export function registerMeetups(app: App) {
  app.get('/v1/deals/:id/meetup-options', {
    schema: { params: ids, response: { 200: options } },
  }, async request => {
    const { id } = request.params
    const deal = loadDeal(db, id, actor(request))
    const { rows } = db.query<OptionRow>(
      `SELECT o.* FROM meetup_options o
       JOIN slots s ON s.id = o.slot_id AND s.seller_id = $2
         AND (s.venue, s.time_zone, s.starts_at, s.ends_at) = (o.venue, o.time_zone, o.starts_at, o.ends_at)
       WHERE o.deal_id = $1 AND o.expires_at > ${utcNow} AND ${availableSlots}
       ORDER BY o.starts_at, o.slot_id`,
      [id, deal.seller_id],
    )
    return optionDetails(id, rows)
  })

  app.post('/v1/deals/:id/meetup-options', {
    schema: {
      params: ids,
      body: z.object({
        slotIds: z.array(z.uuid()).min(1).max(50),
        expiresAt: z.iso.datetime({ offset: true }),
      }),
      response: { 201: options },
    },
  }, async (request, reply) => {
    const who = actor(request)
    if (who.role !== 'seller' || who.kind !== 'agent') fail(403, 'FORBIDDEN', 'Seller agent required')
    const id = request.params.id.toLowerCase()
    const expiresAt = new Date(request.body.expiresAt).toISOString()
    const slotIds = [...new Set(request.body.slotIds.map(value => value.toLowerCase()))]
    const rows = await tx(async client => {
      const deal = loadDeal(client, id, who)
      const confirmed = client.query(
        `SELECT 1 FROM meetups WHERE deal_id = $1 AND status = 'confirmed'`, [id],
      )
      if (confirmed.rowCount) fail(409, 'DEAL_BOOKED', 'Deal already has a confirmed meetup')
      const expiry = client.query(`SELECT 1 WHERE $1 > ${utcNow}`, [expiresAt])
      if (!expiry.rowCount) fail(410, 'OPTIONS_EXPIRED', 'Meetup options have expired')
      client.query('DELETE FROM meetup_options WHERE deal_id = $1', [id])
      const result = client.query(
        `INSERT INTO meetup_options (deal_id, slot_id, venue, time_zone, starts_at, ends_at, expires_at)
         SELECT $1, s.id, s.venue, s.time_zone, s.starts_at, s.ends_at, $4 FROM slots s
         WHERE s.seller_id = $2 AND s.id IN (SELECT value FROM json_each($3)) AND ${availableSlots}`,
        [id, deal.seller_id, JSON.stringify(slotIds), expiresAt],
      )
      if (result.rowCount !== slotIds.length) fail(409, 'SLOT_UNAVAILABLE', 'A selected slot is unavailable')
      return client.query<OptionRow>(`SELECT * FROM meetup_options WHERE deal_id = $1
        ORDER BY starts_at, slot_id`, [id]).rows
    })
    return reply.code(201).send(optionDetails(id, rows))
  })

  app.post('/v1/deals/:id/meetups', {
    schema: { params: ids, body: z.object({ slotId: z.uuid() }), response: { 201: meetup } },
  }, async (request, reply) => {
    const who = actor(request)
    if (who.role !== 'buyer' || who.kind !== 'user') fail(403, 'FORBIDDEN', 'Buyer session required')
    const { id } = request.params
    const { slotId } = request.body
    const row = await tx(async client => {
      const deal = loadDeal(client, id, who)
      const confirmed = client.query(
        `SELECT 1 FROM meetups WHERE deal_id = $1 AND status = 'confirmed'`, [id],
      )
      if (confirmed.rowCount) fail(409, 'DEAL_BOOKED', 'Deal already has a confirmed meetup')
      const { rows: [offered] } = client.query<{ active: number }>(
        `SELECT expires_at > ${utcNow} AS active FROM meetup_options WHERE deal_id = $1 AND slot_id = $2`,
        [id, slotId],
      )
      if (!offered) fail(409, 'SLOT_NOT_OFFERED', 'Slot is outside the offered options')
      if (!offered.active) fail(410, 'OPTIONS_EXPIRED', 'Meetup options have expired')
      const { rows } = client.query<MeetupRow>(
        `INSERT INTO meetups (deal_id, slot_id, venue, time_zone, starts_at, ends_at)
         SELECT o.deal_id, s.id, s.venue, s.time_zone, s.starts_at, s.ends_at
         FROM meetup_options o JOIN slots s ON s.id = o.slot_id
           AND (s.venue, s.time_zone, s.starts_at, s.ends_at) = (o.venue, o.time_zone, o.starts_at, o.ends_at)
         WHERE o.deal_id = $1 AND s.seller_id = $2 AND s.id = $3
           AND o.expires_at > ${utcNow} AND ${availableSlots}
         ON CONFLICT DO NOTHING
         RETURNING *`,
        [id, deal.seller_id, slotId],
      )
      if (!rows.length) fail(409, 'SLOT_UNAVAILABLE', 'Selected slot is unavailable')
      const booked = rows[0]
      client.query('DELETE FROM meetup_options WHERE deal_id = $1', [id])
      recordMeetupChange(client, booked, deal)
      return booked
    })
    return reply.code(201).send(meetupDetails(row, who.userId))
  })

  app.get('/v1/meetups/:id', {
    schema: { params: ids, response: { 200: meetup } },
  }, async request => {
    const who = actor(request)
    return meetupDetails(loadMeetup(db, request.params.id, who), who.userId)
  })

  app.post('/v1/meetups/:id/cancel', {
    schema: {
      params: ids,
      body: z.object({ reason: z.string().trim().min(1).max(500), version: z.number().int().positive() }),
      response: { 200: meetup },
    },
  }, async request => {
    const who = actor(request)
    if (who.kind !== 'user') fail(403, 'FORBIDDEN', 'Participant session required')
    const { reason, version } = request.body
    const row = await tx(async client => {
      const current = loadMeetup(client, request.params.id, who)
      if (current.booking_version !== version || current.status !== 'confirmed') {
        fail(409, 'BOOKING_CONFLICT', 'Meetup status or version changed')
      }
      const { rows } = client.query<MeetupRow>(
        `UPDATE meetups SET status = 'canceled', cancel_reason = $2,
           booking_version = booking_version + 1, updated_at = ${utcNow}
         WHERE id = $1 RETURNING *`,
        [current.id, reason],
      )
      recordMeetupChange(client, rows[0], current)
      return rows[0]
    })
    return meetupDetails(row, who.userId)
  })

  app.get('/v1/meetups/:id/calendar.ics', {
    schema: {
      params: ids,
      response: { 200: { content: { 'text/calendar': { schema: z.string() } } } },
    },
  }, async (request, reply) => {
    const who = actor(request)
    if (who.kind !== 'user') fail(403, 'FORBIDDEN', 'Participant session required')
    const row = loadMeetup(db, request.params.id, who)
    const calendar = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Marketplace//Meetups//EN',
      'BEGIN:VEVENT',
      `UID:${calendarEventId(row.id, who.userId)}@marketplace`,
      `DTSTAMP:${icsDate(row.updated_at)}`,
      `DTSTART:${icsDate(row.starts_at)}`,
      `DTEND:${icsDate(row.ends_at)}`,
      `SEQUENCE:${row.booking_version - 1}`,
      `STATUS:${row.status === 'confirmed' ? 'CONFIRMED' : 'CANCELLED'}`,
      'SUMMARY:Marketplace meetup',
      `LOCATION:${icsText(row.venue)}`,
      'END:VEVENT',
      'END:VCALENDAR',
    ].map(foldCalendarLine).join('\r\n') + '\r\n'
    return reply
      .header('Cache-Control', 'private, no-store')
      .header('Content-Disposition', `attachment; filename="meetup-${row.id}.ics"`)
      .type('text/calendar; charset=utf-8')
      .send(calendar)
  })

  app.get('/v1/notifications', {
    schema: {
      querystring: z.object({
        cursor: z.uuid().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(20),
      }),
      response: { 200: z.object({ items: z.array(notification), nextCursor: z.uuid().nullable() }) },
    },
  }, async request => {
    const who = actor(request)
    if (who.kind !== 'user') fail(403, 'FORBIDDEN', 'User session required')
    const { cursor, limit } = request.query
    const { rows } = db.query<NotificationRow>(
      `SELECT id, meetup_id, kind, created_at, read_at FROM notifications
       WHERE user_id = $1 AND ($2 IS NULL OR (created_at, id) < (
         SELECT created_at, id FROM notifications WHERE id = $2 AND user_id = $1
       ))
       ORDER BY created_at DESC, id DESC LIMIT $3`,
      [who.userId, cursor ?? null, limit + 1],
    )
    const page = rows.slice(0, limit)
    return { items: page.map(inboxDetails), nextCursor: rows.length > limit ? page[limit - 1].id : null }
  })

  app.patch('/v1/notifications/:id', {
    schema: {
      params: ids,
      body: z.object({ read: z.literal(true) }).optional(),
      response: { 200: notification },
    },
  }, async request => {
    const who = actor(request)
    if (who.kind !== 'user') fail(403, 'FORBIDDEN', 'User session required')
    return tx(async client => {
      const { rows } = client.query<NotificationRow>(
        `UPDATE notifications SET read_at = COALESCE(read_at, ${utcNow})
         WHERE id = $1 AND user_id = $2 RETURNING id, meetup_id, kind, created_at, read_at`,
        [request.params.id, who.userId],
      )
      if (!rows.length) fail(404, 'NOT_FOUND', 'Notification not found')
      return inboxDetails(rows[0])
    })
  })
}
