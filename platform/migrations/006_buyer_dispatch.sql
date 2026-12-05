CREATE TABLE buyer_dispatch (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  buyer_id TEXT COLLATE NOCASE NOT NULL REFERENCES accounts(id),
  event TEXT NOT NULL CHECK (json_valid(event)),
  attempts INTEGER NOT NULL DEFAULT 0,
  ready_at INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX buyer_dispatch_ready ON buyer_dispatch (buyer_id, ready_at, id);
