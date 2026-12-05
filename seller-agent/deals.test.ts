import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Deals } from './deals.ts';

const listing = {
  id: 'listing-1', seller: 'seller-1', revision: 1, currency: 'MYR',
  title: 'Used Sony headphones', area: 'Bangsar', floor: 14500, ask: 18000,
};

function fixture() {
  let now = 1_800_000_000_000;
  const deals = new Deals(':memory:', randomBytes(32), () => now);
  deals.putListing(listing);
  const quote = (buyer = 'buyer-1', request = 'req-1', amount = 13000) =>
    deals.quote(listing.seller, listing.id, buyer, request, amount);
  return { deals, quote, advance: (ms: number) => { now += ms; } };
}

test('agent gets a firm counter above the floor and only the buyer can retrieve it', () => {
  const { deals, quote } = fixture();
  const result = quote();
  assert.deepEqual(Object.keys(result), ['offerId']);
  const offer = deals.getOffer('buyer-1', result.offerId);
  assert.equal(offer.terms.price, 15000);
  assert.equal(offer.terms.currency, 'MYR');
  assert.equal('floor' in offer.terms, false);
  assert.throws(() => deals.getOffer('buyer-2', result.offerId), /offer_not_found/);
  assert.throws(() => deals.quote('seller-2', listing.id, 'buyer-1', 'req-2', 15000), /listing_not_found/);
  deals.close();
});

test('counteroffer below the private floor is replaced by the asking price', () => {
  const { deals, quote } = fixture();
  deals.putListing({ ...listing, revision: 2, floor: 16500 });
  assert.equal(deals.getOffer('buyer-1', quote().offerId).terms.price, 18000);
  deals.close();
});

test('quote retries are idempotent and creating new requests cannot reset the budget', () => {
  const { deals, quote } = fixture();
  assert.deepEqual(quote(), quote());
  assert.throws(() => quote('buyer-1', 'req-1', 14000), /request_id_reused/);
  quote('buyer-1', 'req-2');
  quote('buyer-1', 'req-3');
  assert.throws(() => quote('buyer-1', 'req-4'), /negotiation_limit/);
  deals.close();
});

test('price changes, tampered seals and approval by another buyer are rejected', () => {
  const { deals, quote } = fixture();
  const { offerId } = quote();
  const { seal } = deals.getOffer('buyer-1', offerId);
  assert.throws(() => deals.approve('buyer-1', offerId, 18000, seal), /offer_terms_mismatch/);
  assert.throws(() => deals.approve('buyer-1', offerId, 15000, seal + 'x'), /offer_terms_mismatch/);
  assert.throws(() => deals.approve('buyer-2', offerId, 15000, seal), /offer_not_found/);
  deals.close();
});

test('expiry and a changed listing revision invalidate outstanding terms', () => {
  const { deals, quote, advance } = fixture();
  const { offerId } = quote();
  const { seal } = deals.getOffer('buyer-1', offerId);
  deals.putListing({ ...listing, revision: 2, area: 'Mid Valley' });
  assert.throws(() => deals.approve('buyer-1', offerId, 15000, seal), /offer_stale/);
  const fresh = deals.getOffer('buyer-1', quote('buyer-1', 'req-2').offerId);
  advance(15 * 60_000);
  assert.throws(() => deals.approve('buyer-1', fresh.terms.id, 15000, fresh.seal), /offer_expired/);
  deals.close();
});

test('a receipt survives restart and a competing buyer cannot buy the same item', () => {
  const folder = mkdtempSync(join(tmpdir(), 'seller-deals-'));
  const filename = join(folder, 'demo.sqlite');
  const key = randomBytes(32);
  let deals = new Deals(filename, key);
  try {
    deals.putListing(listing);
    const first = deals.getOffer('buyer-1', deals.quote(listing.seller, listing.id, 'buyer-1', 'one', 13000).offerId);
    const second = deals.getOffer('buyer-2', deals.quote(listing.seller, listing.id, 'buyer-2', 'two', 13000).offerId);
    const result = deals.approve('buyer-1', first.terms.id, 15000, first.seal);
    deals.close();
    deals = new Deals(filename, key);
    assert.deepEqual(deals.approve('buyer-1', first.terms.id, 15000, first.seal), result);
    assert.throws(() => deals.approve('buyer-2', second.terms.id, 15000, second.seal), /listing_unavailable/);
  } finally {
    deals.close();
    rmSync(folder, { recursive: true });
  }
});
