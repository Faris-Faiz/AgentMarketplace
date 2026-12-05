-- One saved card per buyer, kept at Stripe. The platform stores only the Stripe ids and the card's display details.
CREATE TABLE buyer_wallets (
  buyer_id text COLLATE NOCASE PRIMARY KEY REFERENCES accounts(id),
  stripe_customer_id text NOT NULL,
  payment_method_id text,
  brand text,
  last4 text,
  exp_month integer,
  exp_year integer,
  updated_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
