import { queueBuyerJob } from './dispatch.ts'
import { z } from 'zod'
import { actor, db, fail, tx } from './shared.ts'
import type { App, DbClient } from './shared.ts'

const uuid = z.uuid()
const money = z.int().positive().max(2_147_483_647)
const currency = z.literal('MYR')
const shortText = z.string().trim().min(1).max(120)
const description = z.string().trim().max(3000)
const attributes = z.record(shortText, z.union([shortText, z.number(), z.boolean()]))
const revision = z.int().positive().max(2_147_483_647)
const expectedRevision = z.strictObject({ expectedRevision: revision })
const page = z.object({ cursor: uuid.optional(), limit: z.coerce.number().int().min(1).max(100).default(25) })
const withPage = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), nextCursor: uuid.nullable() })

const listingDetails = z.object({
  title: shortText,
  description,
  category: shortText.nullable(),
  location: shortText.nullable(),
  attributes,
  askingMinor: money,
})
export const listing = listingDetails.extend({
  id: uuid, sellerId: uuid, sellerAgentId: uuid.nullable(), currency, revision,
  status: z.enum(['draft', 'published', 'sold', 'archived']),
})
const privateListing = listing.extend({ floorMinor: money })
const visibleListing = listing.extend({ floorMinor: money.optional() })
const listingParams = z.object({ listingId: uuid })
// A request matches a listing when every meaningful word of it appears somewhere in the listing's title,
// description, category or attributes, so "rtx 4070 gpu" finds "ASUS RTX 4070 Super" without needing the exact phrase.
const fillerWords = new Set(['a', 'an', 'and', 'any', 'for', 'the', 'to', 'of', 'in', 'on', 'with', 'my', 'me', 'i', 'want', 'wanna', 'need', 'buy', 'looking', 'used', 'new', 'good', 'cheap', 'under', 'around', 'about'])
function searchWords(query: string) {
  const words = query.toLowerCase().split(/[^\p{L}\p{N}.+]+/u).filter(word => word && !fillerWords.has(word))
  return words.length ? [...new Set(words)] : [query.toLowerCase()]
}

const requestParams = z.object({ id: uuid })
const agentParams = z.object({ agentId: uuid })

const buyerCriteria = z.object({
  query: shortText,
  budgetMinor: money,
  currency,
  location: shortText.nullable(),
  attributes,
})
const buyerRequest = buyerCriteria.extend({
  id: uuid, buyerId: uuid, revision, status: z.enum(['active', 'canceled', 'closed']),
})

const slotDetails = z.object({
  venue: shortText,
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }),
  timeZone: z.string().min(1).max(120),
})
const slot = slotDetails.extend({ id: uuid, sellerId: uuid })
const agentRecord = z.object({ id: uuid, name: shortText, role: z.enum(['buyer', 'seller']) })

const listingColumns = `id, seller_id AS "sellerId",
  (SELECT id FROM agents WHERE user_id = listings.seller_id) AS "sellerAgentId",
  title, description, category, location, attributes,
  asking_minor AS "askingMinor", 'MYR' AS currency, status, revision`
const privateColumns = `${listingColumns}, floor_minor AS "floorMinor"`
const requestColumns = `id, buyer_id AS "buyerId", query, budget_minor AS "budgetMinor",
  'MYR' AS currency, location, attributes, revision, status`
const slotColumns = `id, seller_id AS "sellerId", venue, starts_at AS "startsAt", ends_at AS "endsAt",
  time_zone AS "timeZone"`
type Stored<T> = Omit<T, 'attributes'> & { attributes: string }

function decodeAttributes<T extends { attributes: string }>({ attributes: json, ...row }: T) {
  return { ...row, attributes: JSON.parse(json) as z.infer<typeof attributes> }
}

function paginate<T extends { id: string }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit)
  return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null }
}

function human(identity: ReturnType<typeof actor>, role?: 'buyer' | 'seller') {
  if (identity.kind !== 'user' || (role && identity.role !== role)) {
    fail(403, 'FORBIDDEN', 'This operation requires an authorized human session.')
  }
  return identity.userId
}

function requireOwner(rowCount: number | null, code: string, message: string) {
  if (!rowCount) fail(404, code, message)
}

export function registerCatalog(app: App, dispatchBuyer?: string) {
  app.get('/v1/me', {
    schema: { response: { 200: z.object({ userId: uuid, role: agentRecord.shape.role, displayName: shortText }) } },
  }, async request => {
    const identity = actor(request)
    const userId = human(identity)
    const { rows: [row] } = await db.query<{ displayName: string }>(
      'SELECT display_name AS "displayName" FROM accounts WHERE id = $1', [userId])
    return { userId, role: identity.role, ...row }
  })

  app.get('/v1/agents', { schema: { response: { 200: z.object({ items: z.array(agentRecord) }) } } }, async request => {
    const identity = actor(request)
    const userId = human(identity)
    const { rows } = await db.query<{ id: string; name: string }>(
      'SELECT id, name FROM agents WHERE user_id = $1', [userId])
    return { items: rows.map(row => ({ ...row, role: identity.role })) }
  })

  app.get('/v1/listings', {
    schema: {
      querystring: page.extend({
        query: shortText.optional(), maxAskingMinor: z.coerce.number().pipe(money).optional(),
        category: shortText.optional(), location: shortText.optional(),
      }),
      response: { 200: withPage(listing) },
    },
  }, async request => {
    const { cursor, limit, query, maxAskingMinor, category, location } = request.query
    const { rows } = await db.query<Stored<z.infer<typeof listing>>>(`SELECT ${listingColumns} FROM listings
      WHERE status = 'published' AND ($1 IS NULL OR id > $1)
        AND ($2 IS NULL OR instr(lower(title || ' ' || description), lower($2)) > 0)
        AND ($3 IS NULL OR asking_minor <= $3)
        AND ($4 IS NULL OR lower(category) = lower($4))
        AND ($5 IS NULL OR lower(location) = lower($5))
      ORDER BY id LIMIT $6`, [cursor, query, maxAskingMinor, category, location, limit + 1])
    return paginate(rows.map(decodeAttributes), limit)
  })

  // The seller's own inventory in every status, including the private floor price and attributes.
  app.get('/v1/my/listings', {
    schema: { querystring: page, response: { 200: withPage(privateListing) } },
  }, async request => {
    const sellerId = human(actor(request), 'seller')
    const { cursor, limit } = request.query
    const { rows } = await db.query<Stored<z.infer<typeof privateListing>>>(`SELECT ${privateColumns} FROM listings
      WHERE seller_id = $1 AND ($2 IS NULL OR id > $2) ORDER BY id LIMIT $3`, [sellerId, cursor, limit + 1])
    return paginate(rows.map(decodeAttributes), limit)
  })

  app.get('/v1/listings/:listingId', {
    schema: { params: listingParams, response: { 200: visibleListing } },
  }, async request => {
    const { userId } = actor(request)
    const { rows: [row], rowCount } = await db.query<Stored<z.infer<typeof visibleListing>>>(`SELECT ${listingColumns},
      CASE WHEN seller_id = $2 THEN floor_minor END AS "floorMinor"
      FROM listings WHERE id = $1 AND (status = 'published' OR seller_id = $2)`, [request.params.listingId, userId])
    requireOwner(rowCount, 'LISTING_NOT_FOUND', 'Listing not found.')
    const decoded = decodeAttributes(row)
    const { floorMinor, ...details } = decoded
    return floorMinor == null ? details : decoded
  })

  app.post('/v1/listings', {
    schema: {
      body: listingDetails.partial({ description: true, category: true, location: true, attributes: true })
        .extend({ floorMinor: money, agentId: uuid, currency: currency.optional() }).strict(),
      response: { 201: privateListing },
    },
  }, async (request, reply) => {
    const sellerId = human(actor(request), 'seller')
    const body = request.body
    if (body.floorMinor > body.askingMinor) fail(400, 'INVALID_PRICE', 'The floor must be at or below the asking price.')
    const created = await tx(async client => {
      const { rows: [row], rowCount } = await client.query<Stored<z.infer<typeof privateListing>>>(`INSERT INTO listings
        (seller_id, title, description, category, location, attributes, asking_minor, floor_minor)
        SELECT $1, $2, $3, $4, $5, $6, $7, $8
        FROM agents WHERE id = $9 AND user_id = $1 RETURNING ${privateColumns}`, [
        sellerId, body.title, body.description ?? '', body.category, body.location,
        JSON.stringify(body.attributes ?? {}), body.askingMinor, body.floorMinor, body.agentId,
      ])
      requireOwner(rowCount, 'AGENT_NOT_FOUND', 'Agent not found.')
      return decodeAttributes(row)
    })
    return reply.code(201).send(created)
  })

  app.patch('/v1/listings/:listingId', {
    schema: {
      params: listingParams,
      body: listingDetails.partial().extend({ expectedRevision: revision, floorMinor: money.optional() }).strict(),
      response: { 200: privateListing },
    },
  }, async request => {
    const sellerId = human(actor(request), 'seller')
    return tx(async client => {
      const { rows: [stored], rowCount } = await client.query<Stored<z.infer<typeof privateListing>>>(`SELECT ${privateColumns}
        FROM listings WHERE id = $1 AND seller_id = $2`, [request.params.listingId, sellerId])
      requireOwner(rowCount, 'LISTING_NOT_FOUND', 'Listing not found.')
      const old = decodeAttributes(stored)
      const { expectedRevision: expected, ...updates } = request.body
      if (old.revision !== expected || (old.status !== 'draft' && old.status !== 'published')) {
        fail(409, 'LISTING_CONFLICT', 'Listing state or revision changed.')
      }
      const next = { ...old, ...updates }
      if (next.floorMinor > next.askingMinor) fail(400, 'INVALID_PRICE', 'The floor must be at or below the asking price.')
      if (!Object.keys(updates).length) return old
      const { rows: [row] } = await client.query<Stored<z.infer<typeof privateListing>>>(`UPDATE listings
        SET title = $2, description = $3, category = $4, location = $5, attributes = $6,
          asking_minor = $7, floor_minor = $8, revision = revision + 1 WHERE id = $1 RETURNING ${privateColumns}`,
      [old.id, next.title, next.description, next.category, next.location, JSON.stringify(next.attributes), next.askingMinor, next.floorMinor])
      return decodeAttributes(row)
    })
  })

  // Stock bookkeeping is not part of any offer's terms, so it must not bump the revision
  // (a revision change would invalidate a buyer's pending approval).
  app.put('/v1/listings/:listingId/inventory', {
    schema: {
      params: listingParams,
      body: z.strictObject({
        stock: z.int().nonnegative().max(1_000_000).optional(),
        reorderLevel: z.int().nonnegative().max(1_000_000).optional(),
        sku: shortText.optional(),
      }),
      response: { 200: privateListing },
    },
  }, async request => {
    const sellerId = human(actor(request), 'seller')
    const { stock, reorderLevel, sku } = request.body
    return tx(async client => {
      const { rows: [stored], rowCount } = await client.query<Stored<z.infer<typeof privateListing>>>(`SELECT ${privateColumns}
        FROM listings WHERE id = $1 AND seller_id = $2`, [request.params.listingId, sellerId])
      requireOwner(rowCount, 'LISTING_NOT_FOUND', 'Listing not found.')
      const old = decodeAttributes(stored)
      if (old.status !== 'draft' && old.status !== 'published') {
        fail(409, 'LISTING_CONFLICT', 'Sold and archived listings cannot be restocked.')
      }
      const merged = { ...old.attributes, ...(stock !== undefined && { stock }),
        ...(reorderLevel !== undefined && { reorderLevel }), ...(sku !== undefined && { sku }) }
      await client.query('UPDATE listings SET attributes = $2 WHERE id = $1', [old.id, JSON.stringify(merged)])
      return { ...old, attributes: merged }
    })
  })

  // A listing with no trading history is removed outright. One that buyers have already
  // negotiated on is archived instead, so deals and audit trails keep pointing at it.
  app.delete('/v1/listings/:listingId', {
    schema: { params: listingParams, response: { 200: z.object({ outcome: z.enum(['deleted', 'archived']) }) } },
  }, async request => {
    const sellerId = human(actor(request), 'seller')
    return tx(async client => {
      const id = request.params.listingId
      const { rows: [row], rowCount } = await client.query<{ status: string }>(
        'SELECT status FROM listings WHERE id = $1 AND seller_id = $2', [id, sellerId])
      requireOwner(rowCount, 'LISTING_NOT_FOUND', 'Listing not found.')
      if (row.status === 'archived') return { outcome: 'archived' as const }
      const busy = await client.query(`SELECT 1 FROM negotiations WHERE listing_id = $1 AND status = 'open'
        UNION ALL SELECT 1 FROM approvals WHERE listing_id = $1 AND status = 'pending'`, [id])
      if (busy.rowCount) fail(409, 'LISTING_IN_USE', 'A buyer is negotiating or approving this listing. Wait for it to finish first.')
      const history = await client.query(`SELECT 1 FROM negotiations WHERE listing_id = $1
        UNION ALL SELECT 1 FROM approvals WHERE listing_id = $1 UNION ALL SELECT 1 FROM deals WHERE listing_id = $1`, [id])
      if (history.rowCount) {
        await client.query(`UPDATE listings SET status = 'archived', revision = revision + 1 WHERE id = $1`, [id])
        return { outcome: 'archived' as const }
      }
      await client.query('DELETE FROM listings WHERE id = $1', [id])
      return { outcome: 'deleted' as const }
    })
  })

  app.post('/v1/listings/:listingId/publish', {
    schema: { params: listingParams, body: expectedRevision, response: { 200: privateListing } },
  }, async request => {
    const sellerId = human(actor(request), 'seller')
    return tx(async client => {
      const id = request.params.listingId
      const { rows: [row] } = await client.query<Stored<z.infer<typeof privateListing>>>(`UPDATE listings
        SET status = 'published', revision = revision + 1
        WHERE id = $1 AND seller_id = $2 AND status = 'draft' AND revision = $3
        RETURNING ${privateColumns}`, [id, sellerId, request.body.expectedRevision])
      if (row) return decodeAttributes(row)
      const { rowCount } = await client.query('SELECT 1 FROM listings WHERE id = $1 AND seller_id = $2', [id, sellerId])
      requireOwner(rowCount, 'LISTING_NOT_FOUND', 'Listing not found.')
      fail(409, 'LISTING_CONFLICT', 'Listing state or revision changed.')
    })
  })

  app.post('/v1/buyer-requests', {
    schema: {
      body: buyerCriteria.partial({ location: true, attributes: true }).strict(),
      response: { 201: buyerRequest },
    },
  }, async (request, reply) => {
    const buyerId = human(actor(request), 'buyer')
    const body = request.body
    const created = await tx(async client => {
      const { rows: [row] } = await client.query<Stored<z.infer<typeof buyerRequest>>>(`INSERT INTO buyer_requests
        (buyer_id, query, budget_minor, location, attributes) VALUES ($1, $2, $3, $4, $5) RETURNING ${requestColumns}`,
      [buyerId, body.query, body.budgetMinor, body.location, JSON.stringify(body.attributes ?? {})])
      queueBuyerJob(client, dispatchBuyer, buyerId, { type: 'buyer.requested', requestId: row.id, revision: row.revision })
      return decodeAttributes(row)
    })
    return reply.code(201).send(created)
  })

  app.get('/v1/buyer-requests', { schema: { querystring: page, response: { 200: withPage(buyerRequest) } } }, async request => {
    const buyerId = human(actor(request), 'buyer')
    const { cursor, limit } = request.query
    const { rows } = await db.query<Stored<z.infer<typeof buyerRequest>>>(`SELECT ${requestColumns} FROM buyer_requests
      WHERE buyer_id = $1 AND ($2 IS NULL OR id > $2) ORDER BY id LIMIT $3`, [buyerId, cursor, limit + 1])
    return paginate(rows.map(decodeAttributes), limit)
  })

  async function getBuyerRequest(id: string, identity: ReturnType<typeof actor>, client: DbClient = db) {
    if (identity.role !== 'buyer') fail(403, 'FORBIDDEN', 'This operation requires buyer authorization.')
    const { rows: [row], rowCount } = await client.query<Stored<z.infer<typeof buyerRequest>>>(`SELECT ${requestColumns}
      FROM buyer_requests WHERE id = $1 AND buyer_id = $2`, [id, identity.userId])
    requireOwner(rowCount, 'BUYER_REQUEST_NOT_FOUND', 'Buyer request not found.')
    return decodeAttributes(row)
  }

  app.get('/v1/buyer-requests/:id', { schema: { params: requestParams, response: { 200: buyerRequest } } },
    async request => getBuyerRequest(request.params.id, actor(request)))

  app.patch('/v1/buyer-requests/:id', {
    schema: {
      params: requestParams,
      body: buyerCriteria.partial().extend({ expectedRevision: revision, status: z.literal('canceled').optional() }).strict(),
      response: { 200: buyerRequest },
    },
  }, async request => {
    const identity = actor(request)
    human(identity, 'buyer')
    return tx(async client => {
      const old = await getBuyerRequest(request.params.id, identity, client)
      const { expectedRevision, ...updates } = request.body
      if (old.status !== 'active' || old.revision !== expectedRevision) {
        fail(409, 'BUYER_REQUEST_CONFLICT', 'Buyer request state or revision changed.')
      }
      if (!Object.keys(updates).length) return old
      const next = { ...old, ...updates }
      const { rows: [row] } = await client.query<Stored<z.infer<typeof buyerRequest>>>(`UPDATE buyer_requests
        SET query = $2, budget_minor = $3, location = $4, attributes = $5, status = $6, revision = revision + 1
        WHERE id = $1 RETURNING ${requestColumns}`,
      [old.id, next.query, next.budgetMinor, next.location, JSON.stringify(next.attributes), next.status])
      await client.query(`UPDATE approvals SET status = 'stale' WHERE status = 'pending' AND offer_id IN (
        SELECT o.id FROM offers o JOIN negotiations n ON n.id = o.negotiation_id WHERE n.buyer_request_id = $1)`, [old.id])
      await client.query(`INSERT INTO negotiation_events (negotiation_id, actor, kind, body)
        SELECT id, 'system', 'closed', json_object('reason', 'The buyer changed or canceled the request.')
        FROM negotiations WHERE buyer_request_id = $1 AND status = 'open'`, [old.id])
      await client.query(`UPDATE negotiations SET status = 'closed', revision = revision + 1, close_reason = 'buyer_request_changed'
        WHERE buyer_request_id = $1 AND status = 'open'`, [old.id])
      if (row.status === 'active') {
        queueBuyerJob(client, dispatchBuyer, identity.userId, { type: 'buyer.requested', requestId: row.id, revision: row.revision })
      }
      return decodeAttributes(row)
    })
  })

  app.get('/v1/buyer-requests/:id/matches', {
    schema: { params: requestParams, querystring: page, response: { 200: withPage(listing) } },
  }, async request => {
    const criteria = await getBuyerRequest(request.params.id, actor(request))
    if (criteria.status !== 'active') return { items: [], nextCursor: null }
    const { cursor, limit } = request.query
    const { rows } = await db.query<Stored<z.infer<typeof listing>>>(`SELECT ${listingColumns} FROM listings
      WHERE status = 'published' AND asking_minor <= $1 AND ($2 IS NULL OR id > $2) AND $3 IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM json_each($7) word
          WHERE instr(lower(title || ' ' || description || ' ' || coalesce(category, '') || ' ' || attributes), word.value) = 0)
        AND ($4 IS NULL OR lower(location) = lower($4)) AND NOT EXISTS (
          SELECT 1 FROM json_each($5) requested JOIN json_each(listings.attributes) actual ON actual.key = requested.key
          WHERE actual.value <> requested.value OR (actual.type <> requested.type
            AND (actual.type NOT IN ('integer','real') OR requested.type NOT IN ('integer','real')))
        )
      ORDER BY id LIMIT $6`, [criteria.budgetMinor, cursor, criteria.query, criteria.location, JSON.stringify(criteria.attributes), limit + 1,
      JSON.stringify(searchWords(criteria.query))])
    return paginate(rows.map(decodeAttributes), limit)
  })

  app.get('/v1/agents/:agentId/meetup-slots', {
    schema: { params: agentParams, querystring: page, response: { 200: withPage(slot) } },
  }, async request => {
    const identity = actor(request)
    if (identity.role !== 'seller') fail(403, 'FORBIDDEN', 'This operation requires seller authorization.')
    const sellerId = identity.userId
    const { cursor, limit } = request.query
    const { rowCount } = await db.query('SELECT 1 FROM agents WHERE id = $1 AND user_id = $2', [request.params.agentId, sellerId])
    requireOwner(rowCount, 'AGENT_NOT_FOUND', 'Agent not found.')
    const { rows } = await db.query<z.infer<typeof slot>>(`SELECT ${slotColumns} FROM slots WHERE seller_id = $1
      AND ($2 IS NULL OR id > $2)
      AND ($4 = 'user' OR (starts_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') AND NOT EXISTS
        (SELECT 1 FROM meetups WHERE slot_id = slots.id AND status = 'confirmed')))
      ORDER BY id LIMIT $3`, [sellerId, cursor, limit + 1, identity.kind])
    return paginate(rows, limit)
  })

  app.post('/v1/agents/:agentId/meetup-slots', {
    schema: { params: agentParams, body: slotDetails.strict(), response: { 201: slot } },
  }, async (request, reply) => {
    const sellerId = human(actor(request), 'seller')
    const body = request.body
    const starts = Date.parse(body.startsAt)
    const ends = Date.parse(body.endsAt)
    if (!(starts > Date.now() && ends > starts)) fail(400, 'INVALID_SLOT', 'The slot must start in the future and end after it starts.')
    try {
      new Intl.DateTimeFormat('en', { timeZone: body.timeZone })
    } catch {
      fail(400, 'INVALID_TIME_ZONE', 'Provide an IANA time zone.')
    }
    if (body.timeZone.startsWith('+') || body.timeZone.startsWith('-')) fail(400, 'INVALID_TIME_ZONE', 'Provide an IANA time zone.')
    const created = await tx(async client => {
      const { rows: [row], rowCount } = await client.query<z.infer<typeof slot>>(`INSERT INTO slots
        (seller_id, venue, starts_at, ends_at, time_zone)
        SELECT $1, $2, $3, $4, $5 FROM agents WHERE id = $6 AND user_id = $1 RETURNING ${slotColumns}`,
      [sellerId, body.venue, new Date(starts).toISOString(), new Date(ends).toISOString(), body.timeZone, request.params.agentId])
      requireOwner(rowCount, 'AGENT_NOT_FOUND', 'Agent not found.')
      return row
    })
    return reply.code(201).send(created)
  })
}
