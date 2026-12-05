CREATE TABLE negotiations (
    id text COLLATE NOCASE PRIMARY KEY DEFAULT (gen_random_uuid()),
    buyer_request_id text COLLATE NOCASE NOT NULL REFERENCES buyer_requests(id),
    listing_id text COLLATE NOCASE NOT NULL REFERENCES listings(id),
    buyer_id text COLLATE NOCASE NOT NULL REFERENCES accounts(id),
    seller_id text COLLATE NOCASE NOT NULL REFERENCES accounts(id),
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'agreed')),
    revision integer NOT NULL DEFAULT 0 CHECK (revision BETWEEN 0 AND 2147483647),
    close_reason text,
    CHECK (buyer_id <> seller_id)
) STRICT;

CREATE TABLE offers (
    id text COLLATE NOCASE PRIMARY KEY DEFAULT (gen_random_uuid()),
    negotiation_id text COLLATE NOCASE NOT NULL REFERENCES negotiations(id),
    revision integer NOT NULL CHECK (revision BETWEEN 1 AND 2147483647),
    kind text NOT NULL CHECK (kind IN ('propose', 'counter', 'firm')),
    amount_minor integer NOT NULL CHECK (amount_minor BETWEEN 1 AND 2147483647),
    currency text NOT NULL CHECK (currency = 'MYR'),
    listing_revision integer NOT NULL CHECK (listing_revision BETWEEN -2147483648 AND 2147483647),
    item_title text NOT NULL,
    conditions text NOT NULL,
    expires_at text NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at, '+0 seconds') IS expires_at),
    UNIQUE (negotiation_id, revision)
) STRICT;

-- A pending approval is the item hold. Its immutable offer carries the exact terms.
CREATE TABLE approvals (
    id text COLLATE NOCASE PRIMARY KEY DEFAULT (gen_random_uuid()),
    offer_id text COLLATE NOCASE NOT NULL UNIQUE REFERENCES offers(id),
    listing_id text COLLATE NOCASE NOT NULL REFERENCES listings(id),
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'declined', 'stale', 'expired')),
    decided_at text CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', decided_at, '+0 seconds') IS decided_at),
    decision_source text CHECK (decision_source = 'app'),
    CHECK ((status IN ('approved', 'declined')) = (decided_at IS NOT NULL)),
    CHECK ((decided_at IS NOT NULL) = (decision_source IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX approvals_one_hold ON approvals (listing_id) WHERE status = 'pending';

CREATE TABLE deals (
    id text COLLATE NOCASE PRIMARY KEY DEFAULT (gen_random_uuid()),
    buyer_id text COLLATE NOCASE NOT NULL REFERENCES accounts(id),
    seller_id text COLLATE NOCASE NOT NULL REFERENCES accounts(id),
    listing_id text COLLATE NOCASE NOT NULL UNIQUE REFERENCES listings(id),
    offer_id text COLLATE NOCASE NOT NULL UNIQUE REFERENCES offers(id),
    approval_id text COLLATE NOCASE NOT NULL UNIQUE REFERENCES approvals(id)
) STRICT;
