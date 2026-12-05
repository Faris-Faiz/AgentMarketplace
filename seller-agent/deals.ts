import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

type Listing = {
  id: string; seller: string; revision: number; currency: string;
  title: string; area: string; floor: number; ask: number;
};
type Terms = {
  id: string; listingId: string; seller: string; buyer: string;
  revision: number; currency: string; title: string; area: string;
  price: number; expiresAt: number;
};
type Receipt = { id: string; terms: Terms; approvedAt: number };

export class DealError extends Error {
  status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}

// Concede a fixed fraction of asking only when the concession stays within policy.
export function firmPrice(ask: number, floor: number, bid: number) {
  const discounted = Math.ceil(ask * 5 / 6);
  return bid >= ask || discounted < floor ? ask : discounted;
}

export class Deals {
  private db: DatabaseSync;
  private key: Buffer;
  private now: () => number;

  constructor(filename: string, key: Buffer, now = Date.now) {
    if (key.length < 32) throw new Error('Signing key must be at least 32 bytes');
    this.key = key;
    this.now = now;
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS listing (
        id TEXT PRIMARY KEY, seller TEXT NOT NULL, revision INTEGER NOT NULL,
        currency TEXT NOT NULL, title TEXT NOT NULL, area TEXT NOT NULL,
        floor INTEGER NOT NULL CHECK(floor > 0), ask INTEGER NOT NULL CHECK(ask >= floor)
      );
      CREATE TABLE IF NOT EXISTS attempt (
        listing TEXT NOT NULL REFERENCES listing(id), buyer TEXT NOT NULL,
        request TEXT NOT NULL, amount INTEGER NOT NULL, response TEXT NOT NULL,
        PRIMARY KEY(listing, buyer, request)
      );
      CREATE TABLE IF NOT EXISTS offer (
        id TEXT PRIMARY KEY, listing TEXT NOT NULL REFERENCES listing(id),
        buyer TEXT NOT NULL, terms TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deal (
        offer TEXT PRIMARY KEY REFERENCES offer(id), listing TEXT NOT NULL UNIQUE,
        receipt TEXT NOT NULL
      );
    `);
  }

  close() { this.db.close(); }

  putListing(listing: Listing) {
    if (![listing.revision, listing.floor, listing.ask].every(Number.isSafeInteger)
        || listing.revision < 1 || listing.floor < 1 || listing.ask < listing.floor) {
      throw new DealError(400, 'invalid_listing');
    }
    const update = this.db.prepare(`
      INSERT INTO listing VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, currency=excluded.currency,
        title=excluded.title, area=excluded.area, floor=excluded.floor, ask=excluded.ask
      WHERE listing.seller=excluded.seller AND excluded.revision > listing.revision
    `).run(listing.id, listing.seller, listing.revision, listing.currency,
      listing.title, listing.area, listing.floor, listing.ask);
    if (!update.changes) throw new DealError(409, 'listing_revision_conflict');
  }

  quote(seller: string, listingId: string, buyer: string, request: string, amount: number) {
    if (!Number.isSafeInteger(amount) || amount < 1 || !buyer || !request) {
      throw new DealError(400, 'invalid_quote_request');
    }
    return this.transaction(() => {
      const listing = this.listing(listingId);
      if (listing.seller !== seller) throw new DealError(404, 'listing_not_found');
      const prior = this.db.prepare(
        'SELECT amount, response FROM attempt WHERE listing=? AND buyer=? AND request=?'
      ).get(listingId, buyer, request);
      if (prior) {
        if (prior.amount !== amount) throw new DealError(409, 'request_id_reused');
        return JSON.parse(String(prior.response)) as { offerId: string };
      }
      if (this.db.prepare('SELECT 1 FROM deal WHERE listing=?').get(listingId)) {
        throw new DealError(409, 'listing_unavailable');
      }
      const count = this.db.prepare(
        'SELECT count(*) AS total FROM attempt WHERE listing=? AND buyer=?'
      ).get(listingId, buyer);
      if (Number(count?.total) >= 3) throw new DealError(429, 'negotiation_limit');

      const price = firmPrice(listing.ask, listing.floor, amount);
      const terms: Terms = {
        id: randomUUID(), listingId, seller, buyer, revision: listing.revision,
        currency: listing.currency, title: listing.title, area: listing.area,
        price, expiresAt: this.now() + 15 * 60_000,
      };
      this.db.prepare('INSERT INTO offer VALUES (?, ?, ?, ?)')
        .run(terms.id, listingId, buyer, JSON.stringify(terms));
      const response = { offerId: terms.id };
      this.db.prepare('INSERT INTO attempt VALUES (?, ?, ?, ?, ?)')
        .run(listingId, buyer, request, amount, JSON.stringify(response));
      return response;
    });
  }

  getOffer(buyer: string, id: string) {
    const terms = this.terms(buyer, id);
    return { terms, seal: this.sign('offer', terms) };
  }

  getApprovedDeal(buyer: string, listingId: string, dealId: string) {
    const row = this.db.prepare(`
      SELECT deal.receipt FROM deal JOIN offer ON deal.offer=offer.id
      WHERE deal.listing=? AND offer.buyer=?
    `).get(listingId, buyer);
    const approval = row ? JSON.parse(String(row.receipt)) : undefined;
    if (approval?.receipt.id !== dealId) throw new DealError(404, 'deal_not_found');
    return approval;
  }

  approve(buyer: string, id: string, price: number, seal: string) {
    return this.transaction(() => {
      const terms = this.terms(buyer, id);
      if (price !== terms.price || !this.validSeal('offer', terms, seal)) {
        throw new DealError(409, 'offer_terms_mismatch');
      }
      const previous = this.db.prepare('SELECT receipt FROM deal WHERE offer=?').get(id);
      if (previous) return JSON.parse(String(previous.receipt)) as ReturnType<Deals['receipt']>;
      if (terms.expiresAt <= this.now()) throw new DealError(410, 'offer_expired');
      const listing = this.listing(terms.listingId);
      if (terms.revision !== listing.revision) throw new DealError(409, 'offer_stale');
      if (this.db.prepare('SELECT 1 FROM deal WHERE listing=?').get(terms.listingId)) {
        throw new DealError(409, 'listing_unavailable');
      }
      const receipt = this.receipt({ id: randomUUID(), terms, approvedAt: this.now() });
      this.db.prepare('INSERT INTO deal VALUES (?, ?, ?)')
        .run(id, terms.listingId, JSON.stringify(receipt));
      return receipt;
    });
  }

  private receipt(receipt: Receipt) {
    return { receipt, seal: this.sign('receipt', receipt) };
  }

  private sign(domain: string, value: object) {
    return createHmac('sha256', this.key)
      .update(domain + '\n' + JSON.stringify(value)).digest('base64url');
  }

  private validSeal(domain: string, value: object, supplied: string) {
    const expected = Buffer.from(this.sign(domain, value));
    const actual = Buffer.from(supplied);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  private listing(id: string): Listing {
    const row = this.db.prepare('SELECT * FROM listing WHERE id=?').get(id);
    if (!row) throw new DealError(404, 'listing_not_found');
    return row as unknown as Listing;
  }

  private terms(buyer: string, id: string): Terms {
    const row = this.db.prepare('SELECT terms FROM offer WHERE id=? AND buyer=?').get(id, buyer);
    if (!row) throw new DealError(404, 'offer_not_found');
    return JSON.parse(String(row.terms));
  }

  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
