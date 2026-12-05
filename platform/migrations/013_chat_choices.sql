-- Quick replies the shopping agent offers under one of its messages, as a JSON array of short strings.
ALTER TABLE chat_messages ADD COLUMN choices text CHECK (choices IS NULL OR json_valid(choices));
