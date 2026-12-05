CREATE TABLE negotiations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    buyer_request_id uuid NOT NULL REFERENCES buyer_requests(id),
    listing_id uuid NOT NULL REFERENCES listings(id),
    buyer_id uuid NOT NULL REFERENCES accounts(id),
    seller_id uuid NOT NULL REFERENCES accounts(id),
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'agreed')),
    revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
    close_reason text,
    CHECK (buyer_id <> seller_id)
);

CREATE TABLE offers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    negotiation_id uuid NOT NULL REFERENCES negotiations(id),
    revision integer NOT NULL CHECK (revision > 0),
    kind text NOT NULL CHECK (kind IN ('propose', 'counter', 'firm')),
    amount_minor integer NOT NULL CHECK (amount_minor > 0),
    currency text NOT NULL CHECK (currency = 'MYR'),
    listing_revision integer NOT NULL,
    item_title text NOT NULL,
    conditions text NOT NULL,
    expires_at timestamptz NOT NULL,
    UNIQUE (negotiation_id, revision)
);

-- A pending approval is the item hold. Its immutable offer carries the exact terms.
CREATE TABLE approvals (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    offer_id uuid NOT NULL UNIQUE REFERENCES offers(id),
    listing_id uuid NOT NULL REFERENCES listings(id),
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'declined', 'stale', 'expired')),
    decided_at timestamptz,
    decision_source text CHECK (decision_source = 'app'),
    CHECK ((status IN ('approved', 'declined')) = (decided_at IS NOT NULL)),
    CHECK ((decided_at IS NOT NULL) = (decision_source IS NOT NULL))
);
CREATE UNIQUE INDEX approvals_one_hold ON approvals (listing_id) WHERE status = 'pending';

CREATE TABLE deals (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    buyer_id uuid NOT NULL REFERENCES accounts(id),
    seller_id uuid NOT NULL REFERENCES accounts(id),
    listing_id uuid NOT NULL UNIQUE REFERENCES listings(id),
    offer_id uuid NOT NULL UNIQUE REFERENCES offers(id),
    approval_id uuid NOT NULL UNIQUE REFERENCES approvals(id)
);
