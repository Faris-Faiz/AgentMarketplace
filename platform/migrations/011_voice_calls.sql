-- One row per phone call placed to collect a buyer's yes/no on a pending approval.
-- The decision itself still goes through the normal approval rules; this table tracks the call.
CREATE TABLE voice_calls (
    id text COLLATE NOCASE PRIMARY KEY DEFAULT (gen_random_uuid()),
    approval_id text COLLATE NOCASE NOT NULL REFERENCES approvals(id),
    buyer_id text COLLATE NOCASE NOT NULL REFERENCES accounts(id),
    offer_revision integer NOT NULL,
    code text NOT NULL CHECK (code GLOB '[0-9][0-9][0-9][0-9][0-9][0-9]'),
    call_sid text,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'dialing', 'verified', 'done', 'failed')),
    outcome text CHECK (outcome IN ('approved', 'declined', 'unclear', 'unavailable')),
    attempts integer NOT NULL DEFAULT 0,
    step integer NOT NULL DEFAULT 0,
    created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE UNIQUE INDEX voice_calls_one_live ON voice_calls (approval_id) WHERE status IN ('queued', 'dialing', 'verified');
CREATE INDEX voice_calls_by_approval ON voice_calls (approval_id, created_at);
