CREATE TABLE accounts (
  id text COLLATE NOCASE PRIMARY KEY DEFAULT (gen_random_uuid()),
  role text NOT NULL CHECK (role IN ('buyer', 'seller')),
  display_name text NOT NULL
) STRICT;

CREATE TABLE agents (
  id text COLLATE NOCASE PRIMARY KEY DEFAULT (gen_random_uuid()),
  user_id text COLLATE NOCASE NOT NULL UNIQUE REFERENCES accounts(id),
  name text NOT NULL
) STRICT;

CREATE TABLE credentials (
  token_hash text PRIMARY KEY,
  user_id text COLLATE NOCASE NOT NULL REFERENCES accounts(id),
  kind text NOT NULL CHECK (kind IN ('user', 'agent')),
  scopes text NOT NULL DEFAULT '[]' CHECK (json_valid(scopes) AND json_type(scopes) = 'array'),
  expires_at text NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at, '+0 seconds') IS expires_at)
) STRICT;

CREATE TABLE listings (
  id text COLLATE NOCASE PRIMARY KEY DEFAULT (gen_random_uuid()),
  seller_id text COLLATE NOCASE NOT NULL REFERENCES accounts(id),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  category text,
  location text,
  attributes text NOT NULL DEFAULT '{}' CHECK (json_valid(attributes) AND json_type(attributes) = 'object'),
  asking_minor integer NOT NULL CHECK (asking_minor BETWEEN 1 AND 2147483647),
  floor_minor integer NOT NULL CHECK (floor_minor BETWEEN 1 AND asking_minor),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'sold', 'archived')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 2147483647)
) STRICT;

CREATE INDEX listings_published_id ON listings (id) WHERE status = 'published';

CREATE TABLE buyer_requests (
  id text COLLATE NOCASE PRIMARY KEY DEFAULT (gen_random_uuid()),
  buyer_id text COLLATE NOCASE NOT NULL REFERENCES accounts(id),
  query text NOT NULL DEFAULT '',
  budget_minor integer NOT NULL CHECK (budget_minor BETWEEN 1 AND 2147483647),
  location text,
  attributes text NOT NULL DEFAULT '{}' CHECK (json_valid(attributes) AND json_type(attributes) = 'object')
) STRICT;

CREATE INDEX buyer_requests_owner_id ON buyer_requests (buyer_id, id);

CREATE TABLE slots (
  id text COLLATE NOCASE PRIMARY KEY DEFAULT (gen_random_uuid()),
  seller_id text COLLATE NOCASE NOT NULL REFERENCES accounts(id),
  venue text NOT NULL,
  starts_at text NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', starts_at, '+0 seconds') IS starts_at),
  ends_at text NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', ends_at, '+0 seconds') IS ends_at) CHECK (ends_at > starts_at),
  time_zone text NOT NULL DEFAULT 'Asia/Kuala_Lumpur'
) STRICT;

CREATE INDEX slots_owner_id ON slots (seller_id, id);

CREATE TABLE idempotency_records (
  user_id text COLLATE NOCASE NOT NULL REFERENCES accounts(id),
  actor_kind text NOT NULL,
  key text NOT NULL,
  fingerprint text NOT NULL,
  status integer,
  content_type text,
  body text,
  PRIMARY KEY (user_id, actor_kind, key)
) STRICT;
