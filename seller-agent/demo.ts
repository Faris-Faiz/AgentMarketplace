import { randomBytes } from 'node:crypto';
import { DealError, Deals } from './deals.ts';

const deals = new Deals(':memory:', randomBytes(32));
try {
  deals.putListing({
    id: 'headphones', seller: 'seller', revision: 1, title: 'Used Sony headphones',
    currency: 'MYR', area: 'Bangsar', floor: 14500, ask: 18000,
  });
  const { offerId } = deals.quote('seller', 'headphones', 'buyer', 'demo-request', 13000);
  const { terms, seal } = deals.getOffer('buyer', offerId);
  console.log('Seller counteroffer:', terms.currency, (terms.price / 100).toFixed(2));
  try {
    deals.approve('buyer', offerId, 18000, seal);
    throw new Error('Tampering unexpectedly succeeded');
  } catch (error) {
    if (!(error instanceof DealError)) throw error;
    console.log('Changed price rejected:', error.message);
  }
  const deal = deals.approve('buyer', offerId, terms.price, seal);
  const replay = deals.approve('buyer', offerId, terms.price, seal);
  console.log('Repeated approval returns same deal:', deal.receipt.id === replay.receipt.id);
  console.log('Buyer receipt:', JSON.stringify(deal, null, 2));
} finally {
  deals.close();
}
