import { z } from 'zod'
import { actor, fail, tx } from './shared.ts'
import type { App, DbClient } from './shared.ts'

const line = (max: number) => z.string().trim().max(max)
const address = z.strictObject({
  recipient: line(80).min(1), phone: line(30).min(6), line1: line(120).min(1), line2: line(120).default(''),
  city: line(60).min(1), state: line(60).min(1), postcode: line(12).min(3), country: z.literal('MY').default('MY'),
  deliverByDefault: z.boolean().default(false),
})
const savedAddress = address.nullable()
const delivery = z.object({
  dealId: z.uuid(), status: z.enum(['requested', 'shipped', 'delivered']), automatic: z.boolean(),
  address: z.object({ recipient: z.string(), phone: z.string(), line1: z.string(), line2: z.string(), city: z.string(), state: z.string(), postcode: z.string(), country: z.string() }),
  courier: z.string().nullable(), trackingNumber: z.string().nullable(),
  requestedAt: z.string(), shippedAt: z.string().nullable(), deliveredAt: z.string().nullable(),
})
const params = z.object({ id: z.uuid() })

type AddressRow = { recipient: string; phone: string; line1: string; line2: string; city: string; state: string; postcode: string; country: string; deliver_by_default: number }
type DeliveryRow = { deal_id: string; status: 'requested' | 'shipped' | 'delivered'; address: string; automatic: number; courier: string | null;
  tracking_number: string | null; requested_at: string; shipped_at: string | null; delivered_at: string | null }

const shape = (row: DeliveryRow) => ({
  dealId: row.deal_id, status: row.status, automatic: row.automatic === 1, address: JSON.parse(row.address),
  courier: row.courier, trackingNumber: row.tracking_number, requestedAt: row.requested_at, shippedAt: row.shipped_at, deliveredAt: row.delivered_at,
})

// Ships the deal to the buyer's saved address. Used by the buyer's button and, for buyers who chose it,
// automatically the moment they approve a deal.
export function requestDelivery(c: DbClient, dealId: string, buyerId: string, automatic: boolean) {
  const existing = c.query<DeliveryRow>('SELECT * FROM deliveries WHERE deal_id = $1', [dealId]).rows[0]
  if (existing) return existing
  const [home] = c.query<AddressRow>('SELECT * FROM buyer_addresses WHERE buyer_id = $1', [buyerId]).rows
  if (!home) fail(409, 'NO_ADDRESS', 'Save a delivery address first.')
  const meetup = c.query('SELECT 1 FROM meetups WHERE deal_id = $1 AND status = \'confirmed\'', [dealId]).rows[0]
  if (meetup) fail(409, 'MEETUP_BOOKED', 'This deal already has a booked meetup.')
  const snapshot = { recipient: home.recipient, phone: home.phone, line1: home.line1, line2: home.line2, city: home.city, state: home.state, postcode: home.postcode, country: home.country }
  c.query('INSERT INTO deliveries (deal_id, address, automatic) VALUES ($1, $2, $3)', [dealId, JSON.stringify(snapshot), automatic ? 1 : 0])
  return c.query<DeliveryRow>('SELECT * FROM deliveries WHERE deal_id = $1', [dealId]).rows[0]
}

export function autoDelivery(c: DbClient, dealId: string, buyerId: string) {
  const [home] = c.query<{ deliver_by_default: number }>('SELECT deliver_by_default FROM buyer_addresses WHERE buyer_id = $1', [buyerId]).rows
  if (home?.deliver_by_default === 1) requestDelivery(c, dealId, buyerId, true)
}

export function registerDelivery(app: App) {
  const user = (req: Parameters<typeof actor>[0], role: 'buyer' | 'seller') => {
    const who = actor(req)
    if (who.kind !== 'user' || who.role !== role) fail(403, 'FORBIDDEN', `Only the ${role} can do this.`)
    return who.userId
  }
  // A deal is visible to its own buyer and seller only.
  const dealFor = (c: DbClient, id: string, userId: string, role: 'buyer' | 'seller') => {
    const [deal] = c.query<{ id: string }>(`SELECT id FROM deals WHERE id = $1 AND ${role}_id = $2`, [id, userId]).rows
    return deal ?? fail(404, 'NOT_FOUND', 'Resource not found')
  }

  app.get('/v1/address', { schema: { response: { 200: savedAddress } } }, async req => {
    const userId = user(req, 'buyer')
    const [row] = await tx(c => c.query<AddressRow>('SELECT * FROM buyer_addresses WHERE buyer_id = $1', [userId]).rows)
    return row ? { recipient: row.recipient, phone: row.phone, line1: row.line1, line2: row.line2, city: row.city, state: row.state,
      postcode: row.postcode, country: 'MY' as const, deliverByDefault: row.deliver_by_default === 1 } : null
  })

  app.put('/v1/address', { schema: { body: address, response: { 200: address } } }, async req => {
    const userId = user(req, 'buyer')
    const a = req.body
    await tx(c => c.query(`INSERT INTO buyer_addresses (buyer_id, recipient, phone, line1, line2, city, state, postcode, country, deliver_by_default)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (buyer_id) DO UPDATE SET recipient = excluded.recipient, phone = excluded.phone, line1 = excluded.line1, line2 = excluded.line2,
        city = excluded.city, state = excluded.state, postcode = excluded.postcode, country = excluded.country,
        deliver_by_default = excluded.deliver_by_default, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    [userId, a.recipient, a.phone, a.line1, a.line2, a.city, a.state, a.postcode, a.country, a.deliverByDefault ? 1 : 0]))
    return a
  })

  // Buyer or seller of the deal (their agent too) can see whether it is being delivered. Only people can see where.
  app.get('/v1/deals/:id/delivery', { schema: { params, response: { 200: delivery.nullable() } } }, async req => {
    const who = actor(req)
    return tx(c => {
      dealFor(c, req.params.id, who.userId, who.role)
      const [row] = c.query<DeliveryRow>('SELECT * FROM deliveries WHERE deal_id = $1', [req.params.id]).rows
      if (!row) return null
      const result = shape(row)
      return who.kind === 'agent'
        ? { ...result, address: { recipient: '', phone: '', line1: '', line2: '', city: result.address.city, state: result.address.state, postcode: '', country: result.address.country } }
        : result
    })
  })

  app.post('/v1/deals/:id/delivery', { schema: { params, response: { 201: delivery } } }, async (req, reply) => {
    const userId = user(req, 'buyer')
    const row = await tx(c => {
      dealFor(c, req.params.id, userId, 'buyer')
      return requestDelivery(c, req.params.id, userId, false)
    })
    return reply.code(201).send(shape(row))
  })

  app.post('/v1/deals/:id/delivery/ship', { schema: { params,
    body: z.strictObject({ courier: line(60).min(1), trackingNumber: line(60).min(1) }), response: { 200: delivery } } }, async req => {
    const userId = user(req, 'seller')
    const row = await tx(c => {
      dealFor(c, req.params.id, userId, 'seller')
      const [current] = c.query<DeliveryRow>('SELECT * FROM deliveries WHERE deal_id = $1', [req.params.id]).rows
      if (!current) fail(409, 'NO_DELIVERY', 'The buyer has not asked for delivery on this deal.')
      if (current.status === 'delivered') fail(409, 'ALREADY_DELIVERED', 'This delivery is complete.')
      c.query(`UPDATE deliveries SET status = 'shipped', courier = $2, tracking_number = $3,
        shipped_at = COALESCE(shipped_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE deal_id = $1`, [req.params.id, req.body.courier, req.body.trackingNumber])
      return c.query<DeliveryRow>('SELECT * FROM deliveries WHERE deal_id = $1', [req.params.id]).rows[0]
    })
    return shape(row)
  })

  app.post('/v1/deals/:id/delivery/received', { schema: { params, response: { 200: delivery } } }, async req => {
    const userId = user(req, 'buyer')
    const row = await tx(c => {
      dealFor(c, req.params.id, userId, 'buyer')
      const [current] = c.query<DeliveryRow>('SELECT * FROM deliveries WHERE deal_id = $1', [req.params.id]).rows
      if (!current) fail(409, 'NO_DELIVERY', 'No delivery was requested for this deal.')
      if (current.status === 'requested') fail(409, 'NOT_SHIPPED', 'The seller has not shipped this yet.')
      c.query(`UPDATE deliveries SET status = 'delivered', delivered_at = COALESCE(delivered_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE deal_id = $1`, [req.params.id])
      return c.query<DeliveryRow>('SELECT * FROM deliveries WHERE deal_id = $1', [req.params.id]).rows[0]
    })
    return shape(row)
  })
}
