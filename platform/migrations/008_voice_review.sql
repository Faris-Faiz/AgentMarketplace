CREATE TABLE voice_reviews (
    approval_id text COLLATE NOCASE PRIMARY KEY REFERENCES approvals(id),
    offer_revision integer NOT NULL,
    buyer_id text COLLATE NOCASE NOT NULL REFERENCES accounts(id),
    enrollment text NOT NULL,
    created_at integer NOT NULL DEFAULT (unixepoch()),
    keypad_code text NOT NULL,
    state text NOT NULL DEFAULT 'queued'
        CHECK (state IN ('queued', 'dispatching', 'calling', 'reviewed', 'ended')),
    call_sid text UNIQUE
) STRICT;

CREATE INDEX voice_reviews_buyer_time ON voice_reviews (buyer_id, created_at);
CREATE INDEX voice_reviews_queued ON voice_reviews (enrollment, created_at) WHERE state = 'queued';
