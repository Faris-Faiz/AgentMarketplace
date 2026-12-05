// Adds a lived-in seller catalogue and five concurrent buyer conversations to the demo seller.
// Run after `npm run db:seed`. Safe to repeat: it does nothing once the catalogue exists.
import { migrate } from './migrate.ts'
import { db, tx } from '../src/shared.ts'

const sellerId = '10000000-0000-4000-8000-000000000002'

// [sku, title, category, asking RM, floor RM, stock, reorder level, condition]
const inventory = [
  ['LMP-001', 'Walnut arc floor lamp', 'lighting', 189, 150, 3, 2, 'like new'],
  ['LMP-002', 'Brass desk lamp', 'lighting', 79, 60, 1, 2, 'good'],
  ['CHR-014', 'Mid-century lounge chair', 'furniture', 420, 340, 2, 1, 'good'],
  ['CHR-021', 'Rattan bar stool (pair)', 'furniture', 160, 125, 6, 2, 'new'],
  ['TBL-007', 'Oak side table', 'furniture', 135, 105, 4, 2, 'good'],
  ['AUD-003', 'Vintage turntable', 'audio', 560, 460, 1, 1, 'serviced'],
  ['AUD-010', 'Bookshelf speakers', 'audio', 240, 190, 0, 1, 'good'],
  ['KIT-005', 'Cast iron skillet set', 'kitchen', 95, 70, 8, 3, 'new'],
  ['KIT-012', 'Espresso machine', 'kitchen', 320, 260, 2, 1, 'refurbished'],
  ['DEC-002', 'Hand-woven wall hanging', 'decor', 68, 50, 5, 2, 'new'],
  ['DEC-009', 'Ceramic planter trio', 'decor', 54, 40, 9, 3, 'new'],
  ['BIK-001', 'Folding commuter bike', 'sports', 480, 390, 1, 1, 'good'],
] as const

const iso = (offsetHours: number) => new Date(Date.now() + offsetHours * 3_600_000).toISOString()

try {
  await migrate()
  const { rowCount: exists } = await db.query("SELECT 1 FROM listings WHERE seller_id = $1 AND attributes LIKE '%LMP-001%'", [sellerId])
  const { rowCount: hasSeller } = await db.query('SELECT 1 FROM accounts WHERE id = $1', [sellerId])
  if (!hasSeller) throw new Error('Run `npm run db:seed` first.')
  if (exists) {
    console.log('Demo market already seeded.')
  } else {
    await tx(async c => {
      const ids = new Map<string, string>()
      for (const [sku, title, category, ask, floor, stock, reorder, condition] of inventory) {
        const { rows: [row] } = await c.query<{ id: string }>(`INSERT INTO listings
          (seller_id, title, description, category, location, attributes, asking_minor, floor_minor, status)
          VALUES ($1, $2, $3, $4, 'Kuala Lumpur', $5, $6, $7, 'published') RETURNING id`, [
          sellerId, title, `${title}, ${condition}.`, category,
          JSON.stringify({ sku, stock, reorderLevel: reorder, condition }), ask * 100, floor * 100,
        ])
        ids.set(sku, row.id)
      }
      await c.query(`INSERT INTO listings (seller_id, title, description, category, location, attributes, asking_minor, floor_minor, status)
        VALUES ($1, 'Linen floor cushions (set of 3)', 'Draft awaiting photos.', 'decor', 'Kuala Lumpur',
          '{"sku":"DEC-015","stock":12,"reorderLevel":4}', 7500, 5500, 'draft')`, [sellerId])

      const buyers: string[] = []
      for (const name of ['Aisyah', 'Daniel', 'Mei Ling', 'Ravi', 'Sofia']) {
        const { rows: [b] } = await c.query<{ id: string }>("INSERT INTO accounts (role, display_name) VALUES ('buyer', $1) RETURNING id", [name])
        buyers.push(b.id)
      }

      type Step = [kind: 'propose' | 'counter' | 'firm', rm: number, conditions: string]
      async function conversation(buyer: string, query: string, budget: number, sku: string, steps: Step[],
        end: 'open' | 'pending' | 'closed' | 'agreed') {
        const listingId = ids.get(sku)!
        const { rows: [{ id: requestId }] } = await c.query<{ id: string }>(`INSERT INTO buyer_requests
          (buyer_id, query, budget_minor, location, status) VALUES ($1, $2, $3, 'Kuala Lumpur', $4) RETURNING id`,
        [buyer, query, budget * 100, end === 'agreed' ? 'closed' : 'active'])
        const { rows: [n] } = await c.query<{ id: string }>(`INSERT INTO negotiations
          (buyer_request_id, listing_id, buyer_id, seller_id, status, revision, close_reason)
          VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [requestId, listingId, buyer, sellerId,
          end === 'closed' ? 'closed' : end === 'agreed' ? 'agreed' : 'open', steps.length,
          end === 'closed' ? 'Buyer budget is below the seller minimum.' : null])
        const title = inventory.find(item => item[0] === sku)![1]
        const offerIds: string[] = []
        let revision = 0
        for (const [kind, rm, conditions] of steps) {
          const { rows: [o] } = await c.query<{ id: string }>(`INSERT INTO offers
            (negotiation_id, revision, kind, amount_minor, currency, listing_revision, item_title, conditions, expires_at)
            VALUES ($1, $2, $3, $4, 'MYR', 1, $5, $6, $7) RETURNING id`,
          [n.id, ++revision, kind, rm * 100, title, conditions, iso(end === 'pending' ? 20 : 48)])
          offerIds.push(o.id)
        }
        if (end === 'pending' || end === 'agreed') {
          const { rows: [a] } = await c.query<{ id: string }>(`INSERT INTO approvals (offer_id, listing_id, status, decided_at, decision_source)
            VALUES ($1, $2, $3, $4, $5) RETURNING id`, [offerIds.at(-1), listingId,
            end === 'agreed' ? 'approved' : 'pending', end === 'agreed' ? iso(-5) : null, end === 'agreed' ? 'app' : null])
          if (end === 'agreed') {
            await c.query("UPDATE listings SET status = 'sold', revision = revision + 1 WHERE id = $1", [listingId])
            const { rows: [d] } = await c.query<{ id: string }>(`INSERT INTO deals (buyer_id, seller_id, listing_id, offer_id, approval_id)
              VALUES ($1, $2, $3, $4, $5) RETURNING id`, [buyer, sellerId, listingId, offerIds.at(-1), a.id])
            return d.id
          }
        }
        return null
      }

      await conversation(buyers[0], 'floor lamp under RM170', 170, 'LMP-001', [
        ['propose', 140, 'Paid in the app, handover in KL.'],
        ['counter', 175, 'Walnut finish is flawless. Best I can do while I still have three in stock.'],
        ['propose', 160, 'Can meet at KL Sentral this week.'],
      ], 'open')
      await conversation(buyers[1], 'lounge chair, budget RM360', 360, 'CHR-014', [
        ['propose', 330, 'Pickup only.'],
        ['counter', 395, 'Solid teak frame, original upholstery. Two left.'],
        ['propose', 360, 'Final: RM360 and I collect on Saturday.'],
        ['firm', 370, 'RM370 firm, meetup at KL Sentral. Hold valid for 20 hours.'],
      ], 'pending')
      await conversation(buyers[2], 'espresso machine under RM250', 250, 'KIT-012', [
        ['propose', 230, 'Paid in the app, then handover.'],
        ['counter', 300, 'Refurbished with a new gasket. Close to my limit.'],
      ], 'closed')
      const dealA = await conversation(buyers[3], 'vintage turntable', 520, 'AUD-003', [
        ['propose', 480, 'Collect this week.'],
        ['firm', 500, 'RM500 firm, tested and serviced. Meet at KL Sentral.'],
      ], 'agreed')
      const dealB = await conversation(buyers[4], 'folding bike', 450, 'BIK-001', [
        ['propose', 420, 'Paid in the app, then handover.'],
        ['firm', 440, 'RM440 firm. Includes the original bag.'],
      ], 'agreed')

      // Deal A has a confirmed handover; deal B is still waiting for a time.
      const { rows: [slot] } = await c.query<{ id: string }>(`INSERT INTO slots (seller_id, venue, starts_at, ends_at, time_zone)
        VALUES ($1, 'KL Sentral main concourse', $2, $3, 'Asia/Kuala_Lumpur') RETURNING id`, [sellerId, iso(30), iso(30.5)])
      await c.query(`INSERT INTO slots (seller_id, venue, starts_at, ends_at, time_zone)
        VALUES ($1, 'Mid Valley south entrance', $2, $3, 'Asia/Kuala_Lumpur')`, [sellerId, iso(54), iso(54.5)])
      await c.query(`INSERT INTO meetups (deal_id, slot_id, venue, time_zone, starts_at, ends_at)
        VALUES ($1, $2, 'KL Sentral main concourse', 'Asia/Kuala_Lumpur', $3, $4)`, [dealA, slot.id, iso(30), iso(30.5)])
      void dealB
    })
    console.log('Seeded 13 listings and 5 buyer conversations for the demo seller.')
  }
} finally {
  await db.end()
}
