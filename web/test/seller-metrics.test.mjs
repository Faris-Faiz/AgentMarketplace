import assert from 'node:assert/strict'
import test from 'node:test'
import { findListing, phaseOf, sellerStats, stockState, transcript, turnOf } from '../lib/seller-metrics.ts'

const listing = (id, over = {}) => ({
  id, title: id, description: '', category: 'decor', location: null, status: 'published', revision: 1,
  askingMinor: 10000, floorMinor: 8000, currency: 'MYR', attributes: { stock: 5, reorderLevel: 2 }, ...over,
})
const conversation = (id, over = {}) => ({
  id, listingId: 'a', itemTitle: 'A', askingMinor: 10000, status: 'open', closeReason: null,
  counterpartAlias: 'Buyer 1', offerCount: 1, approvalStatus: null, dealId: null, lastOffer: null, ...over,
})

test('stock states follow reorder levels, and sold listings hold no stock', () => {
  assert.equal(stockState(listing('a')), 'ok')
  assert.equal(stockState(listing('a', { attributes: { stock: 2, reorderLevel: 2 } })), 'low')
  assert.equal(stockState(listing('a', { attributes: { stock: 0 } })), 'out')
  assert.equal(stockState(listing('a', { attributes: {} })), 'low')
  assert.equal(stockState(listing('a', { status: 'sold' })), 'none')
})

test('dashboard figures combine inventory, deals and conversations', () => {
  const listings = [
    listing('a'), listing('b', { attributes: { stock: 1 }, category: 'audio' }),
    listing('c', { attributes: { stock: 0 } }), listing('d', { status: 'draft' }), listing('e', { status: 'sold', askingMinor: 20000 }),
  ]
  const deals = [{ id: 'd1', listingId: 'e', itemTitle: 'E', amountMinor: 18000, currency: 'MYR', meetupId: 'm' },
    { id: 'd2', listingId: 'a', itemTitle: 'A', amountMinor: 9000, currency: 'MYR', meetupId: null }]
  const conversations = [
    conversation('1'), conversation('2', { approvalStatus: 'pending' }),
    conversation('3', { status: 'agreed' }), conversation('4', { status: 'closed' }), conversation('5', { status: 'agreed' }),
  ]
  const stats = sellerStats(listings, deals, conversations)
  assert.equal(stats.revenueMinor, 27000)
  assert.equal(stats.averageDiscountPct, 10)
  assert.deepEqual([stats.published, stats.drafts], [3, 1])
  assert.equal(stats.unitsInStock, 6)
  assert.equal(stats.stockValueMinor, 60000)
  assert.deepEqual(stats.lowStock.map(item => item.id), ['b'])
  assert.deepEqual(stats.outOfStock.map(item => item.id), ['c'])
  assert.deepEqual(stats.conversations, { negotiating: 1, 'awaiting-approval': 1, won: 2, closed: 1, total: 5 })
  assert.equal(stats.winRatePct, 67)
  assert.deepEqual([stats.awaitingMeetup, stats.confirmedMeetups], [1, 1])
  assert.equal(stats.byCategory[0].category, 'decor')
})

test('empty accounts yield no rates instead of NaN', () => {
  const stats = sellerStats([], [], [])
  assert.equal(stats.winRatePct, null)
  assert.equal(stats.averageDiscountPct, null)
  assert.equal(stats.revenueMinor, 0)
})

test('conversation phase and turn text', () => {
  const buyerTurn = conversation('1', { lastOffer: { kind: 'propose', actor: 'buyer', amountMinor: 1, revision: 1, expiresAt: '' } })
  assert.equal(phaseOf(buyerTurn), 'negotiating')
  assert.match(turnOf(buyerTurn), /Your agent/)
  assert.match(turnOf(conversation('2', { approvalStatus: 'pending' })), /must approve/)
  assert.equal(turnOf(conversation('3', { status: 'closed', closeReason: 'Too low' })), 'Too low')
})

test('transcripts place each offer on the correct side', () => {
  const messages = transcript([
    { id: '1', revision: 1, kind: 'propose', actor: 'buyer', amountMinor: 9000, conditions: 'Cash', expiresAt: '' },
    { id: '2', revision: 2, kind: 'firm', actor: 'seller', amountMinor: 9500, conditions: 'Firm', expiresAt: '' },
  ], minor => `RM${minor / 100}`)
  assert.deepEqual(messages.map(m => [m.side, m.headline]), [['buyer', 'Offers RM90'], ['seller', 'Firm offer at RM95']])
})

test('products are found by SKU, exact title, then partial title among unsold listings', () => {
  const items = [listing('a', { title: 'Brass lamp', attributes: { sku: 'LMP-1' } }), listing('b', { title: 'Brass lamp shade' }),
    listing('c', { title: 'Sold lamp', status: 'sold' })]
  assert.equal(findListing(items, 'lmp-1')?.id, 'a')
  assert.equal(findListing(items, 'brass lamp')?.id, 'a')
  assert.equal(findListing(items, 'shade')?.id, 'b')
  assert.equal(findListing(items, 'sold'), null)
})
