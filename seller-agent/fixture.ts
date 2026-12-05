import { randomBytes } from 'node:crypto';
import { Deals } from './deals.ts';

export function fixture() {
  const listing = {
    id: 'headphones', title: 'Used Sony headphones', condition: 'Used',
    color: 'Black', area: 'Bangsar',
    slots: [{
      id: 'seller-public-slot',
      venue: 'Bangsar LRT public entrance',
      startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    }],
  };
  const deals = new Deals(':memory:', randomBytes(32));
  deals.putListing({
    id: listing.id, title: listing.title, area: listing.area, seller: 'demo-seller',
    revision: 1, currency: 'MYR', floor: 14500, ask: 18000,
  });
  return { listing, deals };
}
