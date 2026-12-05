import { z } from 'zod'
import { actor, fail, tx } from './shared.ts'
import type { App } from './shared.ts'

const params = z.object({ id: z.uuid() })
const payment = z.object({
  enabled: z.boolean(),
  status: z.enum(['unpaid', 'pending', 'paid']),
  amountMinor: z.int().positive(),
  currency: z.literal('MYR'),
  paidAt: z.string().nullable(),
})
const session = payment.extend({ url: z.url().nullable() })

type Row = { deal_id: string; stripe_session_id: string; status: 'pending' | 'paid'; amount_minor: number; currency: string; paid_at: string | null }
type StripeSession = { id: string; url: string | null; payment_status: string; amount_total: number; currency: string }

// Test mode when the key starts with sk_test_. The key never leaves the platform.
function stripeKey() {
  return process.env.STRIPE_SECRET_KEY?.trim() || null
}

async function stripe(method: 'GET' | 'POST', path: string, form?: Record<string, string>) {
  const key = stripeKey()
  if (!key) fail(503, 'PAYMENTS_DISABLED', 'Payments are not configured on this platform.')
  let response: Response
  try {
    response = await fetch(`https://api.stripe.com/v1/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: form ? new URLSearchParams(form) : undefined,
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    fail(502, 'PAYMENT_PROVIDER_UNAVAILABLE', 'Could not reach the payment provider.')
  }
  if (!response.ok) {
    const detail = await response.json().catch(() => null) as { error?: { message?: string } } | null
    fail(502, 'PAYMENT_PROVIDER_ERROR', detail?.error?.message?.slice(0, 200) || 'The payment provider rejected the request.')
  }
  return await response.json() as StripeSession
}

const q = <R>(sql: string, params: readonly unknown[] = []) => tx(c => c.query<R>(sql, params).rows)

async function buyerDeal(id: string, who: ReturnType<typeof actor>, buyerOnly: boolean) {
  const [deal] = await q<{ title: string; amount: number }>(`SELECT o.item_title AS title, o.amount_minor AS amount
    FROM deals d JOIN offers o ON o.id = d.offer_id
    WHERE d.id = $1 AND d.${who.role === 'buyer' ? 'buyer_id' : 'seller_id'} = $2`, [id, who.userId])
  if (!deal) fail(404, 'NOT_FOUND', 'Resource not found')
  if (buyerOnly && (who.kind !== 'user' || who.role !== 'buyer')) fail(403, 'FORBIDDEN', 'Only the buyer can pay for a deal.')
  return deal
}

function summary(deal: { amount: number }, row?: Row, url: string | null = null) {
  return {
    enabled: stripeKey() !== null,
    status: row ? row.status : 'unpaid' as const,
    amountMinor: deal.amount, currency: 'MYR' as const, paidAt: row?.paid_at ?? null, url,
  }
}

export function registerPayments(app: App) {
  const current = async (id: string) => (await q<Row>('SELECT * FROM payments WHERE deal_id = $1', [id]))[0]

  app.get('/v1/deals/:id/payment', { schema: { params, response: { 200: payment } } }, async req => {
    const deal = await buyerDeal(req.params.id, actor(req), false)
    const { url: _url, ...result } = summary(deal, await current(req.params.id))
    return result
  })

  // Starts a hosted Stripe Checkout session for the approved amount. Card details never touch this app.
  app.post('/v1/deals/:id/payment-session', { schema: { params, response: { 200: session } } }, async req => {
    const deal = await buyerDeal(req.params.id, actor(req), true)
    const existing = await current(req.params.id)
    if (existing?.status === 'paid') return summary(deal, existing)
    const web = (process.env.WEB_ORIGIN || 'http://localhost:3000').replace(/\/$/, '')
    const created = await stripe('POST', 'checkout/sessions', {
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'myr',
      'line_items[0][price_data][unit_amount]': String(deal.amount),
      'line_items[0][price_data][product_data][name]': deal.title,
      client_reference_id: req.params.id,
      'metadata[deal_id]': req.params.id,
      success_url: `${web}/?paid=${req.params.id}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${web}/?payCanceled=${req.params.id}`,
    })
    if (!created.url) fail(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider returned no checkout page.')
    await q(`INSERT INTO payments (deal_id, stripe_session_id, amount_minor, currency) VALUES ($1, $2, $3, 'MYR')
      ON CONFLICT (deal_id) DO UPDATE SET stripe_session_id = excluded.stripe_session_id, status = 'pending'`,
    [req.params.id, created.id, deal.amount])
    return summary(deal, await current(req.params.id), created.url)
  })

  // Confirms with Stripe directly (no webhook needed) and records the payment once.
  app.post('/v1/deals/:id/payment/verify', { schema: { params, response: { 200: payment } } }, async req => {
    const deal = await buyerDeal(req.params.id, actor(req), true)
    const row = await current(req.params.id)
    if (!row || row.status === 'paid') return summary(deal, row)
    const checked = await stripe('GET', `checkout/sessions/${encodeURIComponent(row.stripe_session_id)}`)
    if (checked.payment_status === 'paid' && checked.amount_total === row.amount_minor && checked.currency === 'myr') {
      await q("UPDATE payments SET status = 'paid', paid_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE deal_id = $1", [req.params.id])
    }
    return summary(deal, await current(req.params.id))
  })
}
