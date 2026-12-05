import { queueBuyerJob } from './dispatch.ts'
import { z } from 'zod'
import { listing } from './catalog.ts'
import { autoDelivery } from './delivery.ts'
import { actor, db, fail, tx } from './shared.ts'
import type { Actor, App, DbClient } from './shared.ts'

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
const offer = terms.extend({ id: uuid, negotiationId: uuid, revision, kind, actor: z.enum(['buyer', 'seller']) })
const approval = terms.extend({
  id: uuid, negotiationId: uuid, buyerId: uuid, listingId: uuid, offerId: uuid, offerRevision: revision,
  status: z.enum(['pending', 'approved', 'declined', 'stale', 'expired']),
  decidedAt: timestamp.nullable(), decisionSource: z.literal('app').nullable(),
  decisionChannels: z.array(z.literal('app')), dealId: uuid.nullable(),
})
const deal = terms.extend({
  id: uuid, approvalId: uuid, negotiationId: uuid, buyerId: uuid, sellerId: uuid,
  listingId: uuid, offerId: uuid, offerRevision: revision, approvedAt: timestamp,
  sellerAgentId: uuid.nullable(), status: z.literal('approved'),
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
const negotiationFields = `id, buyer_request_id AS "buyerRequestId", listing_id AS "listingId",
  buyer_id AS "buyerId", seller_id AS "sellerId", revision, status, close_reason AS "closeReason"`
const termFields = `offers.listing_revision AS "listingRevision", offers.item_title AS "itemTitle",
  offers.amount_minor AS "amountMinor", offers.currency, offers.conditions, offers.expires_at AS "expiresAt"`
const offerFields = `offers.id, offers.negotiation_id AS "negotiationId", offers.revision, offers.kind,
  CASE offers.kind WHEN 'propose' THEN 'buyer' ELSE 'seller' END AS actor, ${termFields}`
const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"

function onlyAgent(who: Actor, role?: Actor['role']) {
  if (who.kind !== 'agent' || (role && who.role !== role)) fail(403, 'FORBIDDEN', 'Agent delegation required')
}
function participant(who: Actor) {
  return who.role === 'buyer' ? 'buyer_id' : 'seller_id'
}
function logEvent(c: DbClient, negotiationId: string, who: 'buyer_agent' | 'seller_agent' | 'buyer' | 'system',
  kind: 'opened' | 'message' | 'offer' | 'closed' | 'approval_requested' | 'decision', body: Record<string, unknown>,
  visibleTo: 'both' | 'buyer' | 'seller' = 'both') {
  c.query('INSERT INTO negotiation_events (negotiation_id, actor, kind, body, visible_to) VALUES ($1, $2, $3, $4, $5)',
    [negotiationId, who, kind, JSON.stringify(body), visibleTo])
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

function negotiationContext(c: DbClient, id: string, who: Actor) {
  const result = c.query(`SELECT n.*, l.status AS listing_status, l.revision AS listing_revision,
    l.title, l.floor_minor, r.budget_minor, r.status AS request_status, r.revision AS request_revision
    FROM negotiations n JOIN listings l ON l.id = n.listing_id
    JOIN buyer_requests r ON r.id = n.buyer_request_id
    WHERE n.id = $1 AND n.${participant(who)} = $2`, [id, who.userId])
  return result.rows[0] ?? missing()
}

function checkRequest(request: { request_status: string; request_revision: number }, expected?: number) {
  if (request.request_status !== 'active' || (expected !== undefined && request.request_revision !== expected)) {
    conflict('Buyer request is no longer active or has changed')
  }
}

function checkOpen(n: { revision: number, status: string, listing_status: string }, expected: number) {
  if (n.revision !== expected) conflict('Negotiation revision has changed')
  if (n.status !== 'open' || n.listing_status !== 'published') conflict('Item unavailable for negotiation')
}

const effectiveStatus = `CASE
  WHEN a.status <> 'pending' THEN a.status
  WHEN offers.expires_at <= ${now} THEN 'expired'
  WHEN offers.listing_revision <> l.revision OR offers.revision <> n.revision
    OR l.status <> 'published' OR n.status <> 'open' THEN 'stale'
  ELSE 'pending' END`
const approvalFrom = `FROM approvals a JOIN offers ON offers.id = a.offer_id
  JOIN negotiations n ON n.id = offers.negotiation_id JOIN listings l ON l.id = a.listing_id`

function approvalById(c: DbClient, id: string, buyerId: string) {
  const result = c.query(`SELECT a.id, n.id AS "negotiationId", n.buyer_id AS "buyerId",
    a.listing_id AS "listingId", offers.id AS "offerId", offers.revision AS "offerRevision",
    ${termFields}, ${effectiveStatus} AS status, a.decided_at AS "decidedAt",
    a.decision_source AS "decisionSource", d.id AS "dealId"
    ${approvalFrom} LEFT JOIN deals d ON d.approval_id = a.id
    WHERE a.id = $1 AND n.buyer_id = $2`, [id, buyerId])
  const row = result.rows[0] ?? missing()
  return { ...row, decisionChannels: row.status === 'pending' ? ['app'] : [] }
}

// Retire inactive holds before taking a new hold in the same write transaction.
function releaseInactive(c: DbClient, listingId: string) {
  c.query(`UPDATE approvals AS old SET status = current.status FROM (
    SELECT a.id, ${effectiveStatus} AS status ${approvalFrom}
    WHERE a.listing_id = $1 AND a.status = 'pending'
  ) current WHERE old.id = current.id AND current.status <> 'pending'`, [listingId])
}

// Shared by the app and the phone call. `via` is recorded in the audit trail so a call decision stays distinguishable.
export async function decideApproval(c: DbClient, dispatchBuyer: string | undefined, buyerId: string, id: string,
  input: { decision: 'yes' | 'no'; offerRevision: number }, via: 'app' | 'phone') {
  const current = approvalById(c, id, buyerId)
  if (current.offerRevision !== input.offerRevision) conflict('Decision revision differs from approval')
  const yes = input.decision === 'yes'
  const outcome = yes ? 'approved' : 'declined'
  if (current.status === outcome) return current
  if (current.status === 'expired') expired()
  if (current.status !== 'pending') conflict('Approval has changed or already has a decision')
  const n = negotiationContext(c, current.negotiationId, { userId: buyerId, role: 'buyer', kind: 'user' })
  if (yes) checkRequest(n)
  if (yes && current.amountMinor > n.budget_minor) conflict('Offer exceeds your current budget')
  const decided = await c.query(`UPDATE approvals AS a SET status = $2, decided_at = ${now}, decision_source = 'app'
    FROM offers o WHERE a.id = $1 AND a.status = 'pending' AND o.id = a.offer_id
    AND o.expires_at > ${now} RETURNING id`, [id, outcome])
  if (!decided.rowCount) expired()
  if (yes) {
    const { rows: [deal] } = c.query<{ id: string }>(`INSERT INTO deals (buyer_id, seller_id, listing_id, offer_id, approval_id)
      VALUES ($1, $2, $3, $4, $5) RETURNING id`, [n.buyer_id, n.seller_id, n.listing_id, current.offerId, id])
    autoDelivery(c, deal.id, buyerId)
    queueBuyerJob(c, dispatchBuyer, buyerId, { type: 'deal.approved', dealId: deal.id })
    await c.query("UPDATE buyer_requests SET status = 'closed', revision = revision + 1 WHERE id = $1", [n.buyer_request_id])
    await c.query(`UPDATE approvals SET status = 'stale' WHERE status = 'pending' AND offer_id IN (
      SELECT o.id FROM offers o JOIN negotiations other ON other.id = o.negotiation_id
      WHERE other.buyer_request_id = $1 AND other.id <> $2)`, [n.buyer_request_id, n.id])
    await c.query(`INSERT INTO negotiation_events (negotiation_id, actor, kind, body)
      SELECT id, 'system', 'closed', json_object('reason', 'Buyer approved another seller’s offer.')
      FROM negotiations WHERE buyer_request_id = $1 AND id <> $2 AND status = 'open'`, [n.buyer_request_id, n.id])
    await c.query(`UPDATE negotiations SET status = 'closed', revision = revision + 1, close_reason = 'buyer_request_closed'
      WHERE buyer_request_id = $1 AND id <> $2 AND status = 'open'`, [n.buyer_request_id, n.id])
    await c.query("UPDATE listings SET status = 'sold', revision = revision + 1 WHERE id = $1", [n.listing_id])
  }
  await c.query('UPDATE negotiations SET status = $2, revision = revision + 1 WHERE id = $1', [n.id, yes ? 'agreed' : 'closed'])
  logEvent(c, n.id, 'buyer', 'decision', { approvalId: id, decision: input.decision, amountMinor: current.amountMinor, via })
  return approvalById(c, id, buyerId)
}

export function registerTransactions(app: App, dispatchBuyer?: string) {
  app.get('/v1/workspace', { schema: {
    security: [{ sessionCookie: [] }, { sessionHeader: [] }],
    querystring: z.strictObject({}), response: { 200: workspace },
  } }, async req => {
    const who = actor(req)
    if (who.kind !== 'user') fail(403, 'FORBIDDEN', 'Signed-in user required')
    const summary = who.role === 'seller'
      ? `SELECT json_object('id', id, 'title', title, 'status', status, 'revision', revision,
          'askingMinor', asking_minor, 'currency', 'MYR') AS item
        FROM listings WHERE seller_id = $1 ORDER BY id LIMIT $2`
      : `SELECT json_object('id', a.id, 'negotiationId', n.id, 'listingId', a.listing_id,
          'offerRevision', offers.revision, 'itemTitle', offers.item_title, 'amountMinor', offers.amount_minor,
          'currency', offers.currency, 'conditions', offers.conditions, 'expiresAt', offers.expires_at,
          'status', ${effectiveStatus}, 'dealId', d.id) AS item
        ${approvalFrom} LEFT JOIN deals d ON d.approval_id = a.id WHERE n.buyer_id = $1
        ORDER BY (${effectiveStatus} = 'pending') DESC, COALESCE(a.decided_at, offers.expires_at) DESC, a.id LIMIT $2`
    // Both lists come from one committed snapshot.
    const { rows: [row] } = db.query<{ deals: string, summary: string }>(`SELECT
      (SELECT json_group_array(json(item)) FROM (
        SELECT json_object('id', d.id, 'listingId', d.listing_id, 'itemTitle', o.item_title,
          'amountMinor', o.amount_minor, 'currency', o.currency, 'meetupId', m.id) AS item
        FROM deals d JOIN offers o ON o.id = d.offer_id JOIN approvals a ON a.id = d.approval_id
        LEFT JOIN meetups m ON m.deal_id = d.id AND m.status = 'confirmed'
        WHERE d.${participant(who)} = $1 ORDER BY a.decided_at DESC, d.id LIMIT $2
      )) AS deals,
      (SELECT json_group_array(json(item)) FROM (${summary})) AS summary`, [who.userId, workspaceLimit])
    const deals = JSON.parse(row.deals)
    const items = JSON.parse(row.summary)
    return { role: who.role, deals, approvals: who.role === 'buyer' ? items : [],
      listings: who.role === 'seller' ? items : [] }
  })

  // One row per conversation the signed-in participant is in. The other side's identity is shown
  // only as a short alias, and the seller's floor price and buyer's budget are never included.
  app.get('/v1/negotiations', { schema: {
    querystring: z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }),
    response: { 200: z.object({ items: z.array(z.object({
      id: uuid, listingId: uuid, itemTitle: z.string(), askingMinor: amount, currency, revision,
      status: negotiation.shape.status, closeReason: z.string().nullable(), counterpartAlias: z.string(),
      offerCount: z.number().int().nonnegative(), approvalStatus: approval.shape.status.nullable(),
      dealId: uuid.nullable(),
      lastOffer: offer.pick({ kind: true, actor: true, amountMinor: true, revision: true, expiresAt: true }).nullable(),
    })) }) },
  } }, async req => {
    const who = actor(req)
    if (who.kind !== 'user') fail(403, 'FORBIDDEN', 'Signed-in user required')
    const other = who.role === 'seller' ? 'n.buyer_id' : 'n.seller_id'
    const { rows } = await db.query(`SELECT n.id, n.listing_id AS "listingId", l.title AS "itemTitle",
      l.asking_minor AS "askingMinor", 'MYR' AS currency, n.revision, n.status, n.close_reason AS "closeReason",
      upper(substr(${other}, 1, 4)) AS alias,
      (SELECT count(*) FROM offers o WHERE o.negotiation_id = n.id) AS "offerCount",
      (SELECT a.status FROM approvals a JOIN offers o ON o.id = a.offer_id WHERE o.negotiation_id = n.id
        ORDER BY o.revision DESC LIMIT 1) AS "approvalStatus",
      (SELECT d.id FROM deals d JOIN approvals a ON a.id = d.approval_id JOIN offers o ON o.id = a.offer_id
        WHERE o.negotiation_id = n.id) AS "dealId",
      (SELECT json_object('kind', o.kind, 'actor', CASE o.kind WHEN 'propose' THEN 'buyer' ELSE 'seller' END,
        'amountMinor', o.amount_minor, 'revision', o.revision, 'expiresAt', o.expires_at)
        FROM offers o WHERE o.negotiation_id = n.id ORDER BY o.revision DESC LIMIT 1) AS "lastOffer"
      FROM negotiations n JOIN listings l ON l.id = n.listing_id
      WHERE n.${participant(who)} = $1 ORDER BY n.rowid DESC LIMIT $2`, [who.userId, req.query.limit])
    return { items: rows.map(({ alias, lastOffer, ...row }) => ({
      ...row, counterpartAlias: `${who.role === 'seller' ? 'Buyer' : 'Seller'} ${alias}`,
      lastOffer: lastOffer ? JSON.parse(lastOffer) : null,
    })) }
  })

  app.post('/v1/negotiations', {
    schema: {
      body: z.strictObject({ buyerRequestId: uuid, listingId: uuid, expectedBuyerRequestRevision: revision.optional() }),
      response: { 201: negotiation },
    },
  }, async (req, reply) => {
    const who = actor(req)
    onlyAgent(who, 'buyer')
    const { buyerRequestId, listingId } = req.body
    const result = await tx(async c => {
      const request = await c.query('SELECT status AS request_status, revision AS request_revision FROM buyer_requests WHERE id = $1 AND buyer_id = $2',
        [buyerRequestId, who.userId])
      if (!request.rowCount) missing()
      checkRequest(request.rows[0], req.body.expectedBuyerRequestRevision)
      const listing = await c.query('SELECT seller_id, status FROM listings WHERE id = $1', [listingId])
      if (!listing.rowCount || listing.rows[0].status !== 'published') missing()
      const created = await c.query(`INSERT INTO negotiations (buyer_request_id, listing_id, buyer_id, seller_id)
        VALUES ($1, $2, $3, $4) RETURNING ${negotiationFields}`, [buyerRequestId, listingId, who.userId, listing.rows[0].seller_id])
      logEvent(c, created.rows[0].id, 'buyer_agent', 'opened', { listingId })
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
    const { rows } = await db.query(`SELECT ${offerFields} FROM offers WHERE negotiation_id = $1
      AND revision > $2 ORDER BY revision LIMIT $3`, [id, cursor, limit + 1])
    const items = rows.slice(0, limit)
    return { items, nextCursor: rows.length > limit ? items[limit - 1].revision : null }
  })

  app.post('/v1/negotiations/:id/offers', { schema: {
    params, body: z.strictObject({ expectedRevision: revision, expectedBuyerRequestRevision: revision.optional(),
      expectedListingRevision: revision.optional(), kind, amountMinor: amount, currency,
      conditions: z.string().trim().max(2000).default(''), expiresAt: timestamp.optional() }),
    response: { 201: offer },
  } }, async (req, reply) => {
    const who = actor(req)
    onlyAgent(who)
    const b = req.body
    if ((who.role === 'buyer') !== (b.kind === 'propose')) fail(403, 'FORBIDDEN', 'Offer kind unavailable to this role')
    const result = await tx(async c => {
      const n = negotiationContext(c, req.params.id, who)
      checkRequest(n, b.expectedBuyerRequestRevision)
      checkOpen(n, b.expectedRevision)
      if (b.expectedListingRevision !== undefined && b.expectedListingRevision !== n.listing_revision) {
        conflict('Listing revision has changed')
      }
      if (who.role === 'buyer' ? b.amountMinor > n.budget_minor : b.amountMinor < n.floor_minor) {
        conflict('Offer outside your authorized price range')
      }
      const expiresAt = b.expiresAt ? new Date(b.expiresAt).toISOString() : null
      const inserted = await c.query(`INSERT INTO offers
        (negotiation_id, revision, kind, amount_minor, currency, listing_revision, item_title, conditions, expires_at)
        SELECT $1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes'))
        WHERE $9 IS NULL OR $9 > ${now}
        RETURNING ${offerFields}`, [n.id, n.revision + 1, b.kind, b.amountMinor, b.currency,
        n.listing_revision, n.title, b.conditions, expiresAt])
      if (!inserted.rowCount) expired()
      await c.query('UPDATE negotiations SET revision = revision + 1 WHERE id = $1', [n.id])
      const o = inserted.rows[0]
      logEvent(c, n.id, who.role === 'buyer' ? 'buyer_agent' : 'seller_agent', 'offer', {
        offerId: o.id, revision: o.revision, offerKind: o.kind, amountMinor: o.amountMinor, currency: o.currency,
        conditions: o.conditions, expiresAt: o.expiresAt })
      releaseInactive(c, n.listing_id)
      return o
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
      const n = negotiationContext(c, req.params.id, who)
      if (n.revision !== req.body.expectedRevision || n.status !== 'open') conflict('Negotiation is closed or has changed')
      const closed = await c.query(`UPDATE negotiations SET status = 'closed', close_reason = $2,
        revision = revision + 1 WHERE id = $1 RETURNING ${negotiationFields}`, [n.id, req.body.reason])
      logEvent(c, n.id, who.role === 'buyer' ? 'buyer_agent' : 'seller_agent', 'closed', { reason: req.body.reason })
      releaseInactive(c, n.listing_id)
      return closed.rows[0]
    })
  })

  app.post('/v1/negotiations/:id/approvals', { schema: {
    params, body: z.strictObject({ offerId: uuid, offerRevision: revision, expectedBuyerRequestRevision: revision.optional() }),
    response: { 201: approval },
  } }, async (req, reply) => {
    const who = actor(req)
    onlyAgent(who, 'buyer')
    const result = await tx(async c => {
      const n = negotiationContext(c, req.params.id, who)
      checkRequest(n, req.body.expectedBuyerRequestRevision)
      checkOpen(n, req.body.offerRevision)
      const { rows } = await c.query(`SELECT *, expires_at <= ${now} AS expired FROM offers
        WHERE id = $1 AND negotiation_id = $2`, [req.body.offerId, n.id])
      const o = rows[0] ?? missing()
      if (o.revision !== n.revision || o.listing_revision !== n.listing_revision) conflict('Offer terms have changed')
      if (o.expired) expired()
      if (o.kind !== 'firm' || o.amount_minor > n.budget_minor) conflict('A firm offer within your budget is required')
      releaseInactive(c, n.listing_id)
      const created = await c.query(`INSERT INTO approvals (offer_id, listing_id)
        SELECT id, $2 FROM offers WHERE id = $1 AND expires_at > ${now}
        ON CONFLICT DO NOTHING RETURNING id`, [o.id, n.listing_id])
      if (created.rowCount) {
        logEvent(c, n.id, 'buyer_agent', 'approval_requested', { approvalId: created.rows[0].id, offerId: o.id,
          amountMinor: o.amount_minor, currency: o.currency })
        return approvalById(c, created.rows[0].id, who.userId)
      }
      const { rows: [existing] } = await c.query(`SELECT a.id, a.status, o.expires_at <= ${now} AS expired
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
    return tx(c => decideApproval(c, dispatchBuyer, who.userId, req.params.id, req.body, 'app'))
  })

  app.get('/v1/deals/:id', { schema: { params, response: { 200: deal } } }, async req => {
    const who = actor(req)
    const result = await db.query(`SELECT d.id, d.approval_id AS "approvalId", d.buyer_id AS "buyerId",
      d.seller_id AS "sellerId", seller_agent.id AS "sellerAgentId", 'approved' AS status, d.listing_id AS "listingId", offers.id AS "offerId", offers.revision AS "offerRevision",
      offers.negotiation_id AS "negotiationId", a.decided_at AS "approvedAt", ${termFields},
      m.id AS "meetupId", CASE WHEN e.meetup_id IS NOT NULL THEN 'pending' END AS "calendarSyncStatus"
      FROM deals d JOIN approvals a ON a.id = d.approval_id JOIN offers ON offers.id = d.offer_id
      LEFT JOIN agents seller_agent ON seller_agent.user_id = d.seller_id
      LEFT JOIN meetups m ON m.deal_id = d.id AND m.status = 'confirmed'
      LEFT JOIN meetup_calendar_outbox e ON e.meetup_id = m.id AND e.user_id = $2 AND e.booking_version = m.booking_version
      WHERE d.id = $1 AND d.${participant(who)} = $2`, [req.params.id, who.userId])
    return result.rows[0] ?? missing()
  })

  const eventRecord = z.object({
    id: z.int(), at: timestamp, actor: z.enum(['buyer_agent', 'seller_agent', 'buyer', 'system']),
    kind: z.enum(['opened', 'message', 'offer', 'closed', 'approval_requested', 'decision']),
    body: z.record(z.string(), z.unknown()), private: z.boolean(),
  })

  // Agents narrate what they say to each other (A2A) so the buyer and seller can audit it later.
  app.post('/v1/negotiations/:id/messages', { schema: {
    params, body: z.strictObject({
      topic: z.string().trim().min(1).max(60),
      text: z.string().trim().min(1).max(2000),
      peer: z.string().trim().min(1).max(2000).optional(),
      private: z.boolean().optional(),
    }),
    response: { 201: eventRecord },
  } }, async (req, reply) => {
    const who = actor(req)
    onlyAgent(who)
    // Reasoning stays on the poster's side; the other party only sees what was actually sent.
    // The buyer's safety screening is never shown to the seller, whatever the agent asked for.
    const screening = who.role === 'buyer' && (req.body.topic === 'guardrail' || req.body.topic === 'caution')
    const keepPrivate = !!req.body.private || screening
    const row = await tx(async c => {
      const n = negotiationContext(c, req.params.id, who)
      logEvent(c, n.id, who.role === 'buyer' ? 'buyer_agent' : 'seller_agent', 'message',
        { topic: req.body.topic, text: req.body.text, ...(req.body.peer ? { reply: req.body.peer } : {}) },
        keepPrivate ? who.role : 'both')
      return c.query<{ id: number; at: string; actor: string; kind: string; body: string }>(
        'SELECT id, at, actor, kind, body FROM negotiation_events WHERE id = last_insert_rowid()').rows[0]
    })
    return reply.code(201).send({ ...row, private: keepPrivate, body: JSON.parse(row.body) } as never)
  })

  app.get('/v1/negotiations/:id/events', { schema: {
    params, querystring: z.object({ after: z.coerce.number().int().nonnegative().default(0) }),
    response: { 200: z.object({ items: z.array(eventRecord), negotiation: negotiation }) },
  } }, async req => {
    const who = actor(req)
    const { rows: [n] } = await db.query(`SELECT ${negotiationFields} FROM negotiations
      WHERE id = $1 AND ${participant(who)} = $2`, [req.params.id, who.userId])
    if (!n) missing()
    const { rows } = await db.query<{ id: number; at: string; actor: string; kind: string; body: string; private: number }>(
      `SELECT id, at, actor, kind, body, visible_to <> 'both' AS private FROM negotiation_events
       WHERE negotiation_id = $1 AND id > $2 AND visible_to IN ('both', $3)
         AND NOT ($3 = 'seller' AND actor = 'buyer_agent' AND kind = 'message'
                  AND json_extract(body, '$.topic') IN ('guardrail', 'caution')) ORDER BY id LIMIT 500`,
      [req.params.id, req.query.after, who.role])
    return { negotiation: n, items: rows.map(row => ({ ...row, private: !!row.private, body: JSON.parse(row.body) })) as never }
  })

  // The buyer's "agent pod": one entry per agent negotiating on this request.
  app.get('/v1/buyer-requests/:id/negotiations', { schema: { params, response: { 200: z.object({ items: z.array(z.object({
    id: uuid, listingId: uuid, listingTitle: z.string(), askingMinor: z.int(), sellerName: z.string(),
    status: z.enum(['open', 'closed', 'agreed']), closeReason: z.string().nullable(),
    latestOffer: z.object({ kind, actor: z.enum(['buyer', 'seller']), amountMinor: z.int() }).nullable(),
    approvalStatus: z.string().nullable(), lastEventAt: timestamp.nullable(), eventCount: z.int(),
  })) }) } } }, async req => {
    const who = actor(req)
    if (who.role !== 'buyer') missing()
    const { rows } = await db.query(`SELECT n.id, n.listing_id AS "listingId", l.title AS "listingTitle",
      l.asking_minor AS "askingMinor", s.display_name AS "sellerName", n.status, n.close_reason AS "closeReason",
      (SELECT json_object('kind', o.kind, 'actor', CASE o.kind WHEN 'propose' THEN 'buyer' ELSE 'seller' END,
        'amountMinor', o.amount_minor) FROM offers o WHERE o.negotiation_id = n.id ORDER BY o.revision DESC LIMIT 1) AS latest,
      (SELECT a.status FROM approvals a JOIN offers o ON o.id = a.offer_id WHERE o.negotiation_id = n.id
        ORDER BY o.revision DESC LIMIT 1) AS "approvalStatus",
      (SELECT max(at) FROM negotiation_events e WHERE e.negotiation_id = n.id AND e.visible_to IN ('both', 'buyer')) AS "lastEventAt",
      (SELECT count(*) FROM negotiation_events e WHERE e.negotiation_id = n.id AND e.visible_to IN ('both', 'buyer')) AS "eventCount"
      FROM negotiations n JOIN listings l ON l.id = n.listing_id JOIN accounts s ON s.id = n.seller_id
      WHERE n.buyer_request_id = $1 AND n.buyer_id = $2 ORDER BY n.rowid`, [req.params.id, who.userId])
    return { items: rows.map(({ latest, ...row }) => ({ ...row, latestOffer: latest ? JSON.parse(latest) : null })) }
  })
}
