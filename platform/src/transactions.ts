import type { PoolClient } from 'pg'
import { z } from 'zod'
import { listing } from './catalog.ts'
import { actor, db, fail, tx } from './shared.ts'
import type { Actor, App } from './shared.ts'

const uuid = z.uuid()
const revision = z.int().nonnegative().max(2147483647)
const timestamp = z.iso.datetime({ offset: true })
const amount = z.int().positive().max(2147483647)
const currency = z.literal('MYR')
const params = z.object({ id: uuid })
const kind = z.enum(['propose', 'counter', 'firm'])
const negotiation = z.object({
  id: uuid, buyerRequestId: uuid, listingId: uuid, buyerId: uuid, sellerId: uuid,
  revision, status: z.enum(['open', 'closed', 'agreed']), closeReason: z.string().nullable(),
})
const terms = z.object({
  listingRevision: revision, itemTitle: z.string(), amountMinor: amount, currency,
  conditions: z.string(), expiresAt: timestamp,
})
const offer = terms.extend({ id: uuid, negotiationId: uuid, revision, kind })
const approval = terms.extend({
  id: uuid, negotiationId: uuid, buyerId: uuid, listingId: uuid, offerId: uuid, offerRevision: revision,
  status: z.enum(['pending', 'approved', 'declined', 'stale', 'expired']),
  decidedAt: timestamp.nullable(), decisionSource: z.literal('app').nullable(),
  decisionChannels: z.array(z.literal('app')), dealId: uuid.nullable(),
})
const deal = terms.extend({
  id: uuid, approvalId: uuid, negotiationId: uuid, buyerId: uuid, sellerId: uuid,
  listingId: uuid, offerId: uuid, offerRevision: revision, approvedAt: timestamp,
  meetupId: uuid.nullable(), calendarSyncStatus: z.literal('pending').nullable(),
})
const workspaceLimit = 50
const workspace = z.object({
  role: z.enum(['buyer', 'seller']),
  approvals: z.array(approval.pick({ id: true, negotiationId: true, listingId: true, itemTitle: true,
    amountMinor: true, currency: true, conditions: true, offerRevision: true, expiresAt: true,
    status: true, dealId: true })).max(workspaceLimit),
  deals: z.array(deal.pick({ id: true, listingId: true, itemTitle: true, amountMinor: true,
    currency: true, meetupId: true })).max(workspaceLimit),
  listings: z.array(listing.pick({ id: true, title: true, status: true, revision: true,
    askingMinor: true, currency: true })).max(workspaceLimit),
})
const negotiationFields = `n.id, n.buyer_request_id AS "buyerRequestId", n.listing_id AS "listingId",
  n.buyer_id AS "buyerId", n.seller_id AS "sellerId", n.revision, n.status, n.close_reason AS "closeReason"`
const termFields = `o.listing_revision AS "listingRevision", o.item_title AS "itemTitle",
  o.amount_minor AS "amountMinor", o.currency, o.conditions, to_json(o.expires_at) AS "expiresAt"`
const offerFields = `o.id, o.negotiation_id AS "negotiationId", o.revision, o.kind, ${termFields}`

function onlyAgent(who: Actor, role?: Actor['role']) {
  if (who.kind !== 'agent' || (role && who.role !== role)) fail(403, 'FORBIDDEN', 'Agent delegation required')
}
function participant(who: Actor) {
  return who.role === 'buyer' ? 'buyer_id' : 'seller_id'
}
function missing(): never {
  return fail(404, 'NOT_FOUND', 'Resource not found')
}
function conflict(message: string): never {
  return fail(409, 'CONFLICT', message)
}
function expired(): never {
  return fail(410, 'OFFER_EXPIRED', 'The offer has expired')
}

// Serialize item mutations on the listing, then read fresh committed negotiation and policy state.
async function lockContext(c: PoolClient, id: string, who: Actor) {
  const locked = await c.query(`SELECT l.id FROM listings l JOIN negotiations n ON n.listing_id = l.id
    WHERE n.id = $1 AND n.${participant(who)} = $2 FOR UPDATE OF l`, [id, who.userId])
  if (!locked.rowCount) missing()
  const result = await c.query(`SELECT n.*, l.status AS listing_status, l.revision AS listing_revision,
    l.title, l.floor_minor, r.budget_minor FROM negotiations n JOIN listings l ON l.id = n.listing_id
    JOIN buyer_requests r ON r.id = n.buyer_request_id WHERE n.id = $1 FOR SHARE OF r`, [id])
  return result.rows[0]
}

function checkOpen(n: { revision: number, status: string, listing_status: string }, expected: number) {
  if (n.revision !== expected) conflict('Negotiation revision has changed')
  if (n.status !== 'open' || n.listing_status !== 'published') conflict('Item unavailable for negotiation')
}

const effectiveStatus = `CASE
  WHEN a.status <> 'pending' THEN a.status
  WHEN o.expires_at <= clock_timestamp() THEN 'expired'
  WHEN o.listing_revision <> l.revision OR o.revision <> n.revision
    OR l.status <> 'published' OR n.status <> 'open' THEN 'stale'
  ELSE 'pending' END`
const approvalFrom = `FROM approvals a JOIN offers o ON o.id = a.offer_id
  JOIN negotiations n ON n.id = o.negotiation_id JOIN listings l ON l.id = a.listing_id`

async function approvalById(c: Pick<PoolClient, 'query'>, id: string, buyerId: string) {
  const result = await c.query(`SELECT a.id, n.id AS "negotiationId", n.buyer_id AS "buyerId",
    a.listing_id AS "listingId", o.id AS "offerId", o.revision AS "offerRevision",
    ${termFields}, ${effectiveStatus} AS status, to_json(a.decided_at) AS "decidedAt",
    a.decision_source AS "decisionSource", d.id AS "dealId"
    ${approvalFrom} LEFT JOIN deals d ON d.approval_id = a.id
    WHERE a.id = $1 AND n.buyer_id = $2`, [id, buyerId])
  const row = result.rows[0] ?? missing()
  return { ...row, decisionChannels: row.status === 'pending' ? ['app'] : [] }
}

// Retire inactive holds under the listing lock so another buyer can reserve immediately.
async function releaseInactive(c: PoolClient, listingId: string) {
  await c.query(`UPDATE approvals old SET status = current.status FROM (
    SELECT a.id, ${effectiveStatus} AS status ${approvalFrom}
    WHERE a.listing_id = $1 AND a.status = 'pending'
  ) current WHERE old.id = current.id AND current.status <> 'pending'`, [listingId])
}

export function registerTransactions(app: App) {
  app.get('/v1/workspace', { schema: {
    security: [{ sessionCookie: [] }, { sessionHeader: [] }],
    querystring: z.strictObject({}), response: { 200: workspace },
  } }, async req => {
    const who = actor(req)
    if (who.kind !== 'user') fail(403, 'FORBIDDEN', 'Signed-in user required')
    return tx(async c => {
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
      const args = [who.userId, workspaceLimit]
      const { rows: deals } = await c.query(`SELECT d.id, d.listing_id AS "listingId",
        o.item_title AS "itemTitle", o.amount_minor AS "amountMinor", o.currency, m.id AS "meetupId"
        FROM deals d JOIN offers o ON o.id = d.offer_id JOIN approvals a ON a.id = d.approval_id
        LEFT JOIN meetups m ON m.deal_id = d.id AND m.status = 'confirmed'
        WHERE d.${participant(who)} = $1 ORDER BY a.decided_at DESC, d.id LIMIT $2`, args)
      if (who.role === 'seller') {
        const { rows: listings } = await c.query(`SELECT id, title, status, revision, asking_minor AS "askingMinor",
          'MYR' AS currency FROM listings WHERE seller_id = $1 ORDER BY id LIMIT $2`, args)
        return { role: who.role, deals, listings, approvals: [] }
      }
      const { rows: approvals } = await c.query(`SELECT * FROM (
        SELECT a.id, n.id AS "negotiationId", a.listing_id AS "listingId", o.revision AS "offerRevision",
          o.item_title AS "itemTitle", o.amount_minor AS "amountMinor", o.currency, o.conditions,
          to_json(o.expires_at) AS "expiresAt", ${effectiveStatus} AS status, d.id AS "dealId",
          COALESCE(a.decided_at, o.expires_at) AS sort_time
        ${approvalFrom} LEFT JOIN deals d ON d.approval_id = a.id WHERE n.buyer_id = $1
      ) summary ORDER BY (status = 'pending') DESC, sort_time DESC, id LIMIT $2`, args)
      return { role: who.role, deals, approvals, listings: [] }
    })
  })

  app.post('/v1/negotiations', {
    schema: { body: z.strictObject({ buyerRequestId: uuid, listingId: uuid }), response: { 201: negotiation } },
  }, async (req, reply) => {
    const who = actor(req)
    onlyAgent(who, 'buyer')
    const { buyerRequestId, listingId } = req.body
    const result = await tx(async c => {
      const request = await c.query('SELECT id FROM buyer_requests WHERE id = $1 AND buyer_id = $2', [buyerRequestId, who.userId])
      if (!request.rowCount) missing()
      const listing = await c.query('SELECT seller_id, status FROM listings WHERE id = $1 FOR UPDATE', [listingId])
      if (!listing.rowCount || listing.rows[0].status !== 'published') missing()
      const created = await c.query(`INSERT INTO negotiations AS n (buyer_request_id, listing_id, buyer_id, seller_id)
        VALUES ($1, $2, $3, $4) RETURNING ${negotiationFields}`, [buyerRequestId, listingId, who.userId, listing.rows[0].seller_id])
      return created.rows[0]
    })
    return reply.code(201).send(result)
  })

  app.get('/v1/negotiations/:id', { schema: { params, response: { 200: negotiation } } }, async req => {
    const who = actor(req)
    const result = await db.query(`SELECT ${negotiationFields} FROM negotiations n
      WHERE n.id = $1 AND n.${participant(who)} = $2`, [req.params.id, who.userId])
    return result.rows[0] ?? missing()
  })

  app.get('/v1/negotiations/:id/offers', { schema: {
    params, querystring: z.object({
      cursor: z.coerce.number().int().nonnegative().max(2147483647).default(0),
      limit: z.coerce.number().int().min(1).max(100).default(50),
    }), response: { 200: z.object({ items: z.array(offer), nextCursor: revision.nullable() }) },
  } }, async req => {
    const who = actor(req)
    const id = req.params.id
    const membership = await db.query(`SELECT id FROM negotiations WHERE id = $1 AND ${participant(who)} = $2`, [id, who.userId])
    if (!membership.rowCount) missing()
    const { limit, cursor } = req.query
    const { rows } = await db.query(`SELECT ${offerFields} FROM offers o WHERE negotiation_id = $1
      AND revision > $2 ORDER BY revision LIMIT $3`, [id, cursor, limit + 1])
    const items = rows.slice(0, limit)
    return { items, nextCursor: rows.length > limit ? items[limit - 1].revision : null }
  })

  app.post('/v1/negotiations/:id/offers', { schema: {
    params, body: z.strictObject({ expectedRevision: revision, kind, amountMinor: amount, currency,
      conditions: z.string().trim().max(2000).default(''), expiresAt: timestamp.optional() }),
    response: { 201: offer },
  } }, async (req, reply) => {
    const who = actor(req)
    onlyAgent(who)
    const b = req.body
    if ((who.role === 'buyer') !== (b.kind === 'propose')) fail(403, 'FORBIDDEN', 'Offer kind unavailable to this role')
    const result = await tx(async c => {
      const n = await lockContext(c, req.params.id, who)
      checkOpen(n, b.expectedRevision)
      if (who.role === 'buyer' ? b.amountMinor > n.budget_minor : b.amountMinor < n.floor_minor) {
        conflict('Offer outside your authorized price range')
      }
      const inserted = await c.query(`INSERT INTO offers AS o
        (negotiation_id, revision, kind, amount_minor, currency, listing_revision, item_title, conditions, expires_at)
        SELECT $1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::timestamptz, clock_timestamp() + interval '15 minutes')
        WHERE $9::timestamptz IS NULL OR $9::timestamptz > clock_timestamp()
        RETURNING ${offerFields}`, [n.id, n.revision + 1, b.kind, b.amountMinor, b.currency,
        n.listing_revision, n.title, b.conditions, b.expiresAt ?? null])
      if (!inserted.rowCount) expired()
      await c.query('UPDATE negotiations SET revision = revision + 1 WHERE id = $1', [n.id])
      await releaseInactive(c, n.listing_id)
      return inserted.rows[0]
    })
    return reply.code(201).send(result)
  })

  app.post('/v1/negotiations/:id/close', { schema: {
    params, body: z.strictObject({ expectedRevision: revision, reason: z.string().trim().min(1).max(500) }),
    response: { 200: negotiation },
  } }, async req => {
    const who = actor(req)
    onlyAgent(who)
    return tx(async c => {
      const n = await lockContext(c, req.params.id, who)
      if (n.revision !== req.body.expectedRevision || n.status !== 'open') conflict('Negotiation is closed or has changed')
      const closed = await c.query(`UPDATE negotiations AS n SET status = 'closed', close_reason = $2,
        revision = revision + 1 WHERE id = $1 RETURNING ${negotiationFields}`, [n.id, req.body.reason])
      await releaseInactive(c, n.listing_id)
      return closed.rows[0]
    })
  })

  app.post('/v1/negotiations/:id/approvals', { schema: {
    params, body: z.strictObject({ offerId: uuid, offerRevision: revision }), response: { 201: approval },
  } }, async (req, reply) => {
    const who = actor(req)
    onlyAgent(who, 'buyer')
    const result = await tx(async c => {
      const n = await lockContext(c, req.params.id, who)
      checkOpen(n, req.body.offerRevision)
      const { rows } = await c.query(`SELECT *, expires_at <= clock_timestamp() AS expired FROM offers
        WHERE id = $1 AND negotiation_id = $2`, [req.body.offerId, n.id])
      const o = rows[0] ?? missing()
      if (o.revision !== n.revision || o.listing_revision !== n.listing_revision) conflict('Offer terms have changed')
      if (o.expired) expired()
      if (o.kind !== 'firm' || o.amount_minor > n.budget_minor) conflict('A firm offer within your budget is required')
      await releaseInactive(c, n.listing_id)
      const created = await c.query(`INSERT INTO approvals (offer_id, listing_id)
        SELECT id, $2 FROM offers WHERE id = $1 AND expires_at > clock_timestamp()
        ON CONFLICT DO NOTHING RETURNING id`, [o.id, n.listing_id])
      if (created.rowCount) return approvalById(c, created.rows[0].id, who.userId)
      const { rows: [existing] } = await c.query(`SELECT a.id, a.status, o.expires_at <= clock_timestamp() AS expired
        FROM offers o LEFT JOIN approvals a ON a.offer_id = o.id WHERE o.id = $1`, [o.id])
      if (existing.expired) expired()
      if (existing.status !== 'pending') conflict('Item or offer already committed')
      return approvalById(c, existing.id, who.userId)
    })
    return reply.code(201).send(result)
  })

  app.get('/v1/approvals/:id', { schema: { params, response: { 200: approval } } }, async req => {
    const who = actor(req)
    if (who.role !== 'buyer') missing()
    return approvalById(db, req.params.id, who.userId)
  })

  app.post('/v1/approvals/:id/decision', { schema: {
    params, body: z.strictObject({ decision: z.enum(['yes', 'no']), offerRevision: revision }),
    response: { 200: approval },
  } }, async req => {
    const who = actor(req)
    if (who.kind !== 'user' || who.role !== 'buyer') fail(403, 'FORBIDDEN', 'Signed-in buyer required')
    const id = req.params.id
    return tx(async c => {
      const target = await c.query(`SELECT n.id FROM approvals a JOIN offers o ON o.id = a.offer_id
        JOIN negotiations n ON n.id = o.negotiation_id WHERE a.id = $1 AND n.buyer_id = $2`, [id, who.userId])
      if (!target.rowCount) missing()
      const n = await lockContext(c, target.rows[0].id, who)
      const current = await approvalById(c, id, who.userId)
      if (current.offerRevision !== req.body.offerRevision) conflict('Decision revision differs from approval')
      const yes = req.body.decision === 'yes'
      const outcome = yes ? 'approved' : 'declined'
      if (current.status === outcome) return current
      if (current.status === 'expired') expired()
      if (current.status !== 'pending') conflict('Approval has changed or already has a decision')
      if (yes && current.amountMinor > n.budget_minor) conflict('Offer exceeds your current budget')
      const decided = await c.query(`UPDATE approvals a SET status = $2, decided_at = clock_timestamp(), decision_source = 'app'
        FROM offers o WHERE a.id = $1 AND a.status = 'pending' AND o.id = a.offer_id
        AND o.expires_at > clock_timestamp() RETURNING a.id`, [id, outcome])
      if (!decided.rowCount) expired()
      if (yes) {
        await c.query(`INSERT INTO deals (buyer_id, seller_id, listing_id, offer_id, approval_id)
          VALUES ($1, $2, $3, $4, $5)`, [n.buyer_id, n.seller_id, n.listing_id, current.offerId, id])
        await c.query("UPDATE listings SET status = 'sold', revision = revision + 1 WHERE id = $1", [n.listing_id])
      }
      await c.query('UPDATE negotiations SET status = $2, revision = revision + 1 WHERE id = $1', [n.id, yes ? 'agreed' : 'closed'])
      return approvalById(c, id, who.userId)
    })
  })

  app.get('/v1/deals/:id', { schema: { params, response: { 200: deal } } }, async req => {
    const who = actor(req)
    const result = await db.query(`SELECT d.id, d.approval_id AS "approvalId", d.buyer_id AS "buyerId",
      d.seller_id AS "sellerId", d.listing_id AS "listingId", o.id AS "offerId", o.revision AS "offerRevision",
      o.negotiation_id AS "negotiationId", to_json(a.decided_at) AS "approvedAt", ${termFields},
      m.id AS "meetupId", CASE WHEN e.meetup_id IS NOT NULL THEN 'pending' END AS "calendarSyncStatus"
      FROM deals d JOIN approvals a ON a.id = d.approval_id JOIN offers o ON o.id = d.offer_id
      LEFT JOIN meetups m ON m.deal_id = d.id AND m.status = 'confirmed'
      LEFT JOIN meetup_calendar_outbox e ON e.meetup_id = m.id AND e.user_id = $2 AND e.booking_version = m.booking_version
      WHERE d.id = $1 AND d.${participant(who)} = $2`, [req.params.id, who.userId])
    return result.rows[0] ?? missing()
  })
}
