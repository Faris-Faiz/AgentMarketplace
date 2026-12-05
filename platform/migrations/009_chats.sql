-- A buyer's conversations with their shopping agent. A thread may end in a buyer request.
CREATE TABLE chat_threads (
  id text COLLATE NOCASE PRIMARY KEY DEFAULT (gen_random_uuid()),
  buyer_id text COLLATE NOCASE NOT NULL REFERENCES accounts(id),
  title text NOT NULL DEFAULT 'New chat',
  brief text CHECK (brief IS NULL OR json_valid(brief)),
  request_id text COLLATE NOCASE REFERENCES buyer_requests(id),
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX chat_threads_by_buyer ON chat_threads (buyer_id, updated_at DESC);
CREATE TABLE chat_messages (
  id integer PRIMARY KEY AUTOINCREMENT,
  thread_id text COLLATE NOCASE NOT NULL REFERENCES chat_threads(id),
  role text NOT NULL CHECK (role IN ('user', 'agent')),
  text text NOT NULL,
  at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX chat_messages_by_thread ON chat_messages (thread_id, id);
