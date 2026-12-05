export type InventoryListing = {
  id: string
  title: string
  description: string
  category: string | null
  location: string | null
  status: 'draft' | 'published' | 'sold' | 'archived'
  revision: number
  askingMinor: number
  floorMinor: number
  currency: string
  attributes: Record<string, string | number | boolean>
}
export type Deal = { id: string; listingId: string; itemTitle: string; amountMinor: number; currency: string; meetupId: string | null }
export type Offer = {
  id: string
  revision: number
  kind: 'propose' | 'counter' | 'firm'
  actor: 'buyer' | 'seller'
  amountMinor: number
  conditions: string
  expiresAt: string
}
export type Conversation = {
  id: string
  listingId: string
  itemTitle: string
  askingMinor: number
  status: 'open' | 'closed' | 'agreed'
  closeReason: string | null
  counterpartAlias: string
  offerCount: number
  approvalStatus: 'pending' | 'approved' | 'declined' | 'stale' | 'expired' | null
  dealId: string | null
  lastOffer: Pick<Offer, 'kind' | 'actor' | 'amountMinor' | 'revision' | 'expiresAt'> | null
}

export type Phase = 'negotiating' | 'awaiting-approval' | 'won' | 'closed'
export const phaseLabel: Record<Phase, string> = {
  negotiating: 'Negotiating', 'awaiting-approval': 'Awaiting buyer approval', won: 'Deal agreed', closed: 'Closed',
}
export type StockState = 'ok' | 'low' | 'out' | 'none'

export function skuOf(listing: InventoryListing): string | null {
  const sku = listing.attributes.sku
  return typeof sku === 'string' && sku ? sku : null
}

/** Units on hand. The platform sells one unit per listing, so a sold listing has none left. */
export function stockOf(listing: InventoryListing): number {
  if (listing.status === 'sold' || listing.status === 'archived') return 0
  const stock = listing.attributes.stock
  return typeof stock === 'number' && stock >= 0 ? stock : 1
}

export function reorderLevelOf(listing: InventoryListing): number {
  const level = listing.attributes.reorderLevel
  return typeof level === 'number' && level >= 0 ? level : 1
}

export function stockState(listing: InventoryListing): StockState {
  if (listing.status === 'sold' || listing.status === 'archived') return 'none'
  const stock = stockOf(listing)
  if (stock === 0) return 'out'
  return stock <= reorderLevelOf(listing) ? 'low' : 'ok'
}

export function phaseOf(conversation: Conversation): Phase {
  if (conversation.status === 'agreed') return 'won'
  if (conversation.status === 'closed') return 'closed'
  return conversation.approvalStatus === 'pending' ? 'awaiting-approval' : 'negotiating'
}

/** One line on who has the next move in a conversation. */
export function turnOf(conversation: Conversation): string {
  const phase = phaseOf(conversation)
  if (phase === 'won') return conversation.dealId ? 'Approved by the buyer' : 'Approved'
  if (phase === 'closed') return conversation.closeReason ?? 'Conversation ended'
  if (phase === 'awaiting-approval') return 'Terms sent. The buyer must approve'
  if (!conversation.lastOffer) return 'Waiting for the buyer agent to open'
  return conversation.lastOffer.actor === 'buyer' ? 'Your agent is preparing a reply' : 'Waiting for the buyer agent'
}

export type SellerStats = {
  revenueMinor: number
  deals: number
  averageDiscountPct: number | null
  published: number
  drafts: number
  unitsInStock: number
  stockValueMinor: number
  lowStock: InventoryListing[]
  outOfStock: InventoryListing[]
  conversations: Record<Phase, number> & { total: number }
  winRatePct: number | null
  awaitingMeetup: number
  confirmedMeetups: number
  byCategory: { category: string; units: number; valueMinor: number }[]
}

export function sellerStats(listings: InventoryListing[], deals: Deal[], conversations: Conversation[]): SellerStats {
  const byId = new Map(listings.map(listing => [listing.id, listing]))
  const live = listings.filter(listing => listing.status === 'published' || listing.status === 'draft')
  const revenueMinor = deals.reduce((sum, deal) => sum + deal.amountMinor, 0)
  const discounts = deals.flatMap(deal => {
    const asking = byId.get(deal.listingId)?.askingMinor
    return asking ? [(asking - deal.amountMinor) / asking] : []
  })
  const counts = { negotiating: 0, 'awaiting-approval': 0, won: 0, closed: 0 }
  for (const conversation of conversations) counts[phaseOf(conversation)]++
  const decided = counts.won + counts.closed
  const categories = new Map<string, { units: number; valueMinor: number }>()
  for (const listing of live.filter(item => item.status === 'published')) {
    const key = listing.category?.trim().toLowerCase() || 'uncategorised'
    const entry = categories.get(key) ?? { units: 0, valueMinor: 0 }
    entry.units += stockOf(listing)
    entry.valueMinor += stockOf(listing) * listing.askingMinor
    categories.set(key, entry)
  }
  return {
    revenueMinor,
    deals: deals.length,
    averageDiscountPct: discounts.length ? Math.round(100 * discounts.reduce((a, b) => a + b, 0) / discounts.length) : null,
    published: listings.filter(item => item.status === 'published').length,
    drafts: listings.filter(item => item.status === 'draft').length,
    unitsInStock: live.filter(item => item.status === 'published').reduce((sum, item) => sum + stockOf(item), 0),
    stockValueMinor: live.filter(item => item.status === 'published')
      .reduce((sum, item) => sum + stockOf(item) * item.askingMinor, 0),
    lowStock: live.filter(item => stockState(item) === 'low'),
    outOfStock: live.filter(item => stockState(item) === 'out'),
    conversations: { ...counts, total: conversations.length },
    winRatePct: decided ? Math.round(100 * counts.won / decided) : null,
    awaitingMeetup: deals.filter(deal => !deal.meetupId).length,
    confirmedMeetups: deals.filter(deal => deal.meetupId).length,
    byCategory: [...categories].map(([category, value]) => ({ category, ...value }))
      .sort((a, b) => b.valueMinor - a.valueMinor),
  }
}

export type TranscriptMessage = {
  id: string
  side: 'buyer' | 'seller'
  amountMinor: number
  headline: string
  detail: string
}

const verbs: Record<Offer['kind'], string> = {
  propose: 'Offers', counter: 'Counters at', firm: 'Firm offer at',
}

export function transcript(offers: Offer[], formatPrice: (minor: number) => string): TranscriptMessage[] {
  return offers.map(offer => ({
    id: offer.id,
    side: offer.actor,
    amountMinor: offer.amountMinor,
    headline: `${verbs[offer.kind]} ${formatPrice(offer.amountMinor)}`,
    detail: offer.conditions,
  }))
}

/** Finds the products an instruction refers to, by SKU first and then by title words. */
export function findListing(listings: InventoryListing[], needle: string): InventoryListing | null {
  const text = needle.trim().toLowerCase()
  if (!text) return null
  const live = listings.filter(item => item.status === 'draft' || item.status === 'published')
  return live.find(item => skuOf(item)?.toLowerCase() === text)
    ?? live.find(item => item.title.toLowerCase() === text)
    ?? live.find(item => item.title.toLowerCase().includes(text))
    ?? null
}
