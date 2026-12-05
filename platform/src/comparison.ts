import { z } from 'zod'
import { actor, db, fail, tx } from './shared.ts'
import type { App } from './shared.ts'
import { getBuyerRequest } from './catalog.ts'
import { effectiveStatus } from './transactions.ts'

const params = z.object({ id: z.uuid() })
const revision = z.int().positive()
const outcome = z.enum(['firm_offer', 'attribute_unverified', 'attribute_mismatch', 'declined', 'not_selected', 'over_budget', 'expired'])
const evidence = z.strictObject({
  listingId: z.uuid(), outcome, offerId: z.uuid().optional(), requiredAttribute: z.string().min(1).max(120).optional(),
})
const entry = z.object({
  listingId: z.uuid(), sellerId: z.uuid(), sellerName: z.string(),
  outcome: z.enum([...outcome.options, 'winner', 'higher_firm_offer']),
  amountMinor: z.int().positive().nullable(), currency: z.literal('MYR'),
  requiredAttribute: z.string().nullable(), approvalId: z.uuid().nullable(), savingsMinor: z.int().nonnegative().nullable(),
})

export function registerComparison(app: App) {
  const path = '/v1/buyer-requests/:id/comparison'
  app.post(path, { schema: {
    params, body: z.strictObject({ expectedBuyerRequestRevision: revision, items: z.array(evidence).min(1).max(3) }),
    response: { 200: z.object({ revision }) },
  } }, async req => {
    const who = actor(req)
    if (who.kind !== 'agent' || who.role !== 'buyer') fail(403, 'FORBIDDEN', 'Buyer agent required.')
    return tx(async c => {
      const id = req.params.id
      const request = await getBuyerRequest(id, who, c)
      if (request.revision !== req.body.expectedBuyerRequestRevision || request.status !== 'active') {
        fail(409, 'BUYER_REQUEST_CONFLICT', 'Buyer request state or revision changed.')
      }
      if (c.query('SELECT 1 FROM buyer_comparison WHERE request_id = $1 AND request_revision = $2', [id, request.revision]).rowCount) {
        fail(409, 'COMPARISON_EXISTS', 'Comparison is already recorded for this revision.')
      }
      const listingIds = req.body.items.map(item => item.listingId.toLowerCase())
      if (new Set(listingIds).size !== listingIds.length) fail(400, 'DUPLICATE_LISTING', 'Comparison contains a repeated listing.')
      for (const item of req.body.items) {
        const { listingId } = item
        const { rows: [negotiated] } = c.query(`SELECT 1 FROM negotiations
          WHERE listing_id = $1 AND buyer_request_id = $2 AND buyer_request_revision = $3 LIMIT 1`,
        [listingId, id, request.revision])
        if (!negotiated) {
          if (item.outcome !== 'not_selected' || item.offerId || item.requiredAttribute) {
            fail(400, 'INVALID_CANDIDATE', 'Evidence must reference a negotiation for this request revision.')
          }
          // A public shortlist entry can disappear before the worker opens a negotiation.
          if (!c.query("SELECT id FROM listings WHERE id = $1 AND status = 'published'", [listingId]).rowCount) continue
        }
        const attributeOutcome = item.outcome === 'attribute_mismatch' || item.outcome === 'attribute_unverified'
        if (attributeOutcome !== (item.requiredAttribute !== undefined) ||
            (item.requiredAttribute !== undefined && !Object.hasOwn(request.attributes, item.requiredAttribute))) {
          fail(400, 'INVALID_ATTRIBUTE', 'Evidence must reference a required request attribute.')
        }
        const needsQuote = ['firm_offer', 'over_budget', 'expired'].includes(item.outcome)
        if ((needsQuote && !item.offerId) || (item.offerId && !needsQuote && item.outcome !== 'not_selected')) {
          fail(400, 'INVALID_QUOTE', 'Firm offer reference does not match the outcome.')
        }
        if (item.offerId) {
          const { rows: [quote] } = c.query(`SELECT o.amount_minor, o.expires_at FROM offers o
            JOIN negotiations n ON n.id = o.negotiation_id WHERE o.id = $1 AND o.kind = 'firm'
            AND n.listing_id = $2 AND n.buyer_request_id = $3 AND n.buyer_request_revision = $4`,
          [item.offerId, listingId, id, request.revision])
          if (!quote || (item.outcome === 'firm_offer' && quote.amount_minor > request.budgetMinor) ||
              (item.outcome === 'over_budget' && quote.amount_minor <= request.budgetMinor) ||
              (item.outcome === 'expired' && Date.parse(quote.expires_at) > Date.now())) {
            fail(400, 'INVALID_QUOTE', 'Evidence must match the exact seller firm offer.')
          }
        }
        c.query(`INSERT INTO buyer_comparison
          (request_id, request_revision, listing_id, budget_minor, outcome, required_attribute, offer_id)
          VALUES ($1, $2, $3, $4, $5, $6, $7)`, [id, request.revision, listingId, request.budgetMinor,
          item.outcome, item.requiredAttribute, item.offerId])
      }
      return { revision: request.revision }
    })
  })

  app.get(path, { schema: {
    params, querystring: z.strictObject({ revision: z.coerce.number().pipe(revision).optional() }),
    response: { 200: z.object({ revision, items: z.array(entry) }) },
  } }, async req => {
    const who = actor(req)
    const id = req.params.id
    const request = await getBuyerRequest(id, who)
    // Human approval closes the request and increments its revision without changing its criteria.
    const comparedRevision = req.query.revision ?? (request.status === 'closed' ? Math.max(1, request.revision - 1) : request.revision)
    const { rows } = db.query(`SELECT c.listing_id AS listingId, l.seller_id AS sellerId, s.display_name AS sellerName,
      c.outcome, c.required_attribute AS requiredAttribute, c.budget_minor AS budgetMinor, offers.amount_minor AS amountMinor,
      a.id AS approvalId, ${effectiveStatus} AS approvalStatus
      FROM buyer_comparison c JOIN listings l ON l.id = c.listing_id JOIN accounts s ON s.id = l.seller_id
      LEFT JOIN offers ON offers.id = c.offer_id LEFT JOIN negotiations n ON n.id = offers.negotiation_id
      LEFT JOIN approvals a ON a.offer_id = offers.id
      WHERE c.request_id = $1 AND c.request_revision = $2 ORDER BY s.display_name, c.listing_id`, [id, comparedRevision])
    const selected = rows.filter(row => row.outcome === 'firm_offer' && row.approvalId &&
      (row.approvalStatus === 'pending' || row.approvalStatus === 'approved'))
    const winner = selected.length === 1 ? selected[0] : undefined
    const items = rows.map(row => ({
      listingId: row.listingId, sellerId: row.sellerId, sellerName: row.sellerName, requiredAttribute: row.requiredAttribute,
      amountMinor: row.amountMinor, currency: 'MYR' as const, approvalId: row.approvalId,
      outcome: row === winner ? 'winner' : winner && row.outcome === 'firm_offer' && row.amountMinor > winner.amountMinor
        ? 'higher_firm_offer' : row.outcome,
      savingsMinor: row === winner ? row.budgetMinor - row.amountMinor : null,
    }))
    return { revision: comparedRevision, items }
  })
}
