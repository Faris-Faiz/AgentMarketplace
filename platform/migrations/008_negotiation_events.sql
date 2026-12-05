-- Append-only audit trail for every negotiation: platform facts plus the agents' messages.
CREATE TABLE negotiation_events (
  id integer PRIMARY KEY AUTOINCREMENT,
  negotiation_id text COLLATE NOCASE NOT NULL REFERENCES negotiations(id),
  at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  actor text NOT NULL CHECK (actor IN ('buyer_agent', 'seller_agent', 'buyer', 'system')),
  kind text NOT NULL CHECK (kind IN ('opened', 'message', 'offer', 'closed', 'approval_requested', 'decision')),
  body text NOT NULL CHECK (json_valid(body))
) STRICT;
CREATE INDEX negotiation_events_by_negotiation ON negotiation_events (negotiation_id, id);
CREATE TRIGGER negotiation_events_no_update BEFORE UPDATE ON negotiation_events
BEGIN SELECT RAISE(ABORT, 'negotiation_events is append-only'); END;
CREATE TRIGGER negotiation_events_no_delete BEFORE DELETE ON negotiation_events
BEGIN SELECT RAISE(ABORT, 'negotiation_events is append-only'); END;
