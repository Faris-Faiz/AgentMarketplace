-- A chat can now produce several buyer requests, one per item in a shopping plan.
-- chat_threads.request_id stays as the first one for older readers.
CREATE TABLE chat_request_links (
  thread_id text COLLATE NOCASE NOT NULL REFERENCES chat_threads(id),
  request_id text COLLATE NOCASE NOT NULL UNIQUE REFERENCES buyer_requests(id),
  position integer NOT NULL,
  PRIMARY KEY (thread_id, request_id)
) STRICT;
INSERT INTO chat_request_links (thread_id, request_id, position)
  SELECT id, request_id, 0 FROM chat_threads WHERE request_id IS NOT NULL;
