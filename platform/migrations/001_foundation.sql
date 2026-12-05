CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role text NOT NULL CHECK (role IN ('buyer', 'seller')),
  display_name text NOT NULL
);

CREATE TABLE agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES accounts(id),
  name text NOT NULL
);

CREATE TABLE credentials (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES accounts(id),
  kind text NOT NULL CHECK (kind IN ('user', 'agent')),
  scopes text[] NOT NULL DEFAULT '{}',
  expires_at timestamptz NOT NULL
);

CREATE TABLE listings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL REFERENCES accounts(id),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  category text,
  location text,
  attributes jsonb NOT NULL DEFAULT '{}',
  asking_minor integer NOT NULL CHECK (asking_minor > 0),
  floor_minor integer NOT NULL CHECK (floor_minor BETWEEN 1 AND asking_minor),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'sold', 'archived')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0)
);

CREATE INDEX listings_published_id ON listings (id) WHERE status = 'published';

CREATE TABLE buyer_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_id uuid NOT NULL REFERENCES accounts(id),
  query text NOT NULL DEFAULT '',
  budget_minor integer NOT NULL CHECK (budget_minor > 0),
  location text,
  attributes jsonb NOT NULL DEFAULT '{}'
);

CREATE INDEX buyer_requests_owner_id ON buyer_requests (buyer_id, id);

CREATE TABLE slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id uuid NOT NULL REFERENCES accounts(id),
  venue text NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  time_zone text NOT NULL DEFAULT 'Asia/Kuala_Lumpur'
);

CREATE INDEX slots_owner_id ON slots (seller_id, id);

CREATE TABLE idempotency_records (
  user_id uuid NOT NULL REFERENCES accounts(id),
  actor_kind text NOT NULL,
  key text NOT NULL,
  fingerprint text NOT NULL,
  status integer,
  content_type text,
  body text,
  PRIMARY KEY (user_id, actor_kind, key)
);
