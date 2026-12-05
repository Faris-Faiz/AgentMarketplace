-- The buyer's delivery address, and one delivery per deal that is shipped instead of met in person.
CREATE TABLE buyer_addresses (
  buyer_id text COLLATE NOCASE PRIMARY KEY REFERENCES accounts(id),
  recipient text NOT NULL,
  phone text NOT NULL,
  line1 text NOT NULL,
  line2 text NOT NULL DEFAULT '',
  city text NOT NULL,
  state text NOT NULL,
  postcode text NOT NULL,
  country text NOT NULL DEFAULT 'MY',
  deliver_by_default integer NOT NULL DEFAULT 0 CHECK (deliver_by_default IN (0, 1)),
  updated_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE deliveries (
  deal_id text COLLATE NOCASE PRIMARY KEY REFERENCES deals(id),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'shipped', 'delivered')),
  -- The address as it was when the delivery was requested; later edits do not move a parcel.
  address text NOT NULL CHECK (json_valid(address)),
  automatic integer NOT NULL DEFAULT 0 CHECK (automatic IN (0, 1)),
  courier text,
  tracking_number text,
  requested_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  shipped_at text,
  delivered_at text
) STRICT;
