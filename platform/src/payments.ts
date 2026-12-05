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

async function stripe<T = StripeSession>(method: 'GET' | 'POST', path: string, form?: Record<string, string>, idempotencyKey?: string) {
  const key = stripeKey()
  if (!key) fail(503, 'PAYMENTS_DISABLED', 'Payments are not configured on this platform.')
  let response: Response
  try {
    response = await fetch(`https://api.stripe.com/v1/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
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
  return await response.json() as T
}

const card = z.object({ brand: z.string(), last4: z.string(), expMonth: z.int(), expYear: z.int() })
const wallet = z.object({ enabled: z.boolean(), card: card.nullable() })
type WalletRow = { stripe_customer_id: string; payment_method_id: string | null; brand: string | null; last4: string | null; exp_month: number | null; exp_year: number | null }
type StripePaymentMethod = { id: string; card?: { brand: string; last4: string; exp_month: number; exp_year: number } }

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

function walletSummary(row?: WalletRow) {
  const saved = row?.payment_method_id && row.brand && row.last4 && row.exp_month && row.exp_year
  return { enabled: stripeKey() !== null, card: saved ? { brand: row.brand!, last4: row.last4!, expMonth: row.exp_month!, expYear: row.exp_year! } : null }
}

function onlyBuyer(who: ReturnType<typeof actor>) {
  if (who.kind !== 'user' || who.role !== 'buyer') fail(403, 'FORBIDDEN', 'Only the buyer can manage a saved card.')
  return who.userId
}

export function registerPayments(app: App) {
  const savedWallet = async (buyerId: string) => (await q<WalletRow>('SELECT * FROM buyer_wallets WHERE buyer_id = $1', [buyerId]))[0]
  const web = () => (process.env.WEB_ORIGIN || 'http://localhost:3000').replace(/\/$/, '')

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
    const created = await stripe('POST', 'checkout/sessions', {
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'myr',
      'line_items[0][price_data][unit_amount]': String(deal.amount),
      'line_items[0][price_data][product_data][name]': deal.title,
      client_reference_id: req.params.id,
      'metadata[deal_id]': req.params.id,
      success_url: `${web()}/?paid=${req.params.id}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${web()}/?payCanceled=${req.params.id}`,
    })
    if (!created.url) fail(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider returned no checkout page.')
    await q(`INSERT INTO payments (deal_id, stripe_session_id, amount_minor, currency) VALUES ($1, $2, $3, 'MYR')
      ON CONFLICT (deal_id) DO UPDATE SET stripe_session_id = excluded.stripe_session_id, status = 'pending'`,
    [req.params.id, created.id, deal.amount])
    return summary(deal, await current(req.params.id), created.url)
  })

  // The buyer saves a card once on Stripe's hosted page. Card details never touch this app.
  app.get('/v1/wallet', { schema: { response: { 200: wallet } } }, async req =>
    walletSummary(await savedWallet(onlyBuyer(actor(req)))))

  app.post('/v1/wallet/setup-session', { schema: { response: { 200: z.object({ url: z.url() }) } } }, async req => {
    const buyerId = onlyBuyer(actor(req))
    let customer = (await savedWallet(buyerId))?.stripe_customer_id
    if (!customer) {
      customer = (await stripe<{ id: string }>('POST', 'customers', { 'metadata[buyer_id]': buyerId }, `wallet-customer-${buyerId}`)).id
      await q('INSERT INTO buyer_wallets (buyer_id, stripe_customer_id) VALUES ($1, $2) ON CONFLICT (buyer_id) DO NOTHING', [buyerId, customer])
    }
    const created = await stripe<{ url: string | null }>('POST', 'checkout/sessions', {
      mode: 'setup', customer, currency: 'myr', 'payment_method_types[]': 'card',
      success_url: `${web()}/?walletSession={CHECKOUT_SESSION_ID}`, cancel_url: `${web()}/?walletCanceled=1`,
    })
    if (!created.url) fail(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider returned no page.')
    return { url: created.url }
  })

  app.post('/v1/wallet/verify', { schema: { body: z.strictObject({ sessionId: z.string().regex(/^cs_[A-Za-z0-9_]+$/) }), response: { 200: wallet } } }, async req => {
    const buyerId = onlyBuyer(actor(req))
    const row = await savedWallet(buyerId)
    if (!row) fail(404, 'NOT_FOUND', 'Resource not found')
    const checked = await stripe<{ status: string; customer: string | null; setup_intent?: { status: string; payment_method?: StripePaymentMethod } | null }>(
      'GET', `checkout/sessions/${encodeURIComponent(req.body.sessionId)}?expand[]=setup_intent.payment_method`)
    const method = checked.setup_intent?.payment_method
    // The session must belong to this buyer's own Stripe customer and have succeeded.
    if (checked.customer !== row.stripe_customer_id || checked.status !== 'complete' || checked.setup_intent?.status !== 'succeeded' || !method?.card) return walletSummary(row)
    await q(`UPDATE buyer_wallets SET payment_method_id = $2, brand = $3, last4 = $4, exp_month = $5, exp_year = $6,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE buyer_id = $1`,
    [buyerId, method.id, method.card.brand, method.card.last4, method.card.exp_month, method.card.exp_year])
    return walletSummary(await savedWallet(buyerId))
  })

  app.delete('/v1/wallet', { schema: { response: { 200: wallet } } }, async req => {
    const buyerId = onlyBuyer(actor(req))
    const row = await savedWallet(buyerId)
    if (row?.payment_method_id) {
      await stripe('POST', `payment_methods/${encodeURIComponent(row.payment_method_id)}/detach`, {})
      await q('UPDATE buyer_wallets SET payment_method_id = NULL, brand = NULL, last4 = NULL, exp_month = NULL, exp_year = NULL WHERE buyer_id = $1', [buyerId])
    }
    return walletSummary(await savedWallet(buyerId))
  })

  // Pays an approved deal with the saved card, with no checkout page. The amount is the approved offer's price, never
  // supplied by the caller, and only the signed-in buyer (not an agent) can trigger it.
  app.post('/v1/deals/:id/pay-saved', { schema: { params, response: { 200: payment } } }, async req => {
    const who = actor(req)
    const deal = await buyerDeal(req.params.id, who, true)
    const existing = await current(req.params.id)
    if (existing?.status === 'paid') return summary(deal, existing)
    const row = await savedWallet(who.userId)
    if (!row?.payment_method_id) fail(409, 'NO_SAVED_CARD', 'Save a card first.')
    const intent = await stripe<{ id: string; status: string }>('POST', 'payment_intents', {
      amount: String(deal.amount), currency: 'myr', customer: row.stripe_customer_id, payment_method: row.payment_method_id,
      confirm: 'true', off_session: 'true', description: deal.title, 'metadata[deal_id]': req.params.id,
    }, `pay-saved-${req.params.id}-${deal.amount}`)
    if (intent.status !== 'succeeded') fail(402, 'CARD_NEEDS_ATTENTION', 'The bank needs you to confirm this payment. Use the checkout page instead.')
    await q(`INSERT INTO payments (deal_id, stripe_session_id, status, amount_minor, currency, paid_at) VALUES ($1, $2, 'paid', $3, 'MYR', strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      ON CONFLICT (deal_id) DO UPDATE SET stripe_session_id = excluded.stripe_session_id, status = 'paid', paid_at = excluded.paid_at`,
    [req.params.id, intent.id, deal.amount])
    return summary(deal, await current(req.params.id))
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
