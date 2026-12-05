CREATE TABLE meetup_options (
  deal_id text COLLATE NOCASE NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  slot_id text COLLATE NOCASE NOT NULL REFERENCES slots(id) ON DELETE CASCADE,
  venue text NOT NULL,
  time_zone text NOT NULL,
  starts_at text NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', starts_at, '+0 seconds') IS starts_at),
  ends_at text NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', ends_at, '+0 seconds') IS ends_at),
  expires_at text NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at, '+0 seconds') IS expires_at),
  PRIMARY KEY (deal_id, slot_id)
) STRICT;

CREATE TABLE meetups (
  id text COLLATE NOCASE PRIMARY KEY DEFAULT (gen_random_uuid()),
  deal_id text COLLATE NOCASE NOT NULL REFERENCES deals(id),
  slot_id text COLLATE NOCASE NOT NULL REFERENCES slots(id),
  venue text NOT NULL,
  time_zone text NOT NULL,
  starts_at text NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', starts_at, '+0 seconds') IS starts_at),
  ends_at text NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', ends_at, '+0 seconds') IS ends_at),
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'canceled')),
  booking_version integer NOT NULL DEFAULT 1 CHECK (booking_version BETWEEN -2147483648 AND 2147483647),
  cancel_reason text,
  updated_at text NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 seconds') IS updated_at) DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE UNIQUE INDEX meetups_confirmed_deal ON meetups(deal_id) WHERE status = 'confirmed';
CREATE UNIQUE INDEX meetups_confirmed_slot ON meetups(slot_id) WHERE status = 'confirmed';

CREATE TABLE meetup_calendar_outbox (
  meetup_id text COLLATE NOCASE NOT NULL REFERENCES meetups(id),
  user_id text COLLATE NOCASE NOT NULL REFERENCES accounts(id),
  booking_version integer NOT NULL CHECK (booking_version BETWEEN -2147483648 AND 2147483647),
  event_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('upsert', 'cancel')),
  created_at text NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds') IS created_at) DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (meetup_id, user_id, booking_version)
) STRICT;

CREATE TABLE notifications (
  id text COLLATE NOCASE PRIMARY KEY DEFAULT (gen_random_uuid()),
  user_id text COLLATE NOCASE NOT NULL REFERENCES accounts(id),
  meetup_id text COLLATE NOCASE NOT NULL REFERENCES meetups(id),
  kind text NOT NULL CHECK (kind IN ('meetup.confirmed', 'meetup.canceled')),
  created_at text NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds') IS created_at) DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  read_at text CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', read_at, '+0 seconds') IS read_at),
  UNIQUE (user_id, meetup_id, kind)
) STRICT;

CREATE INDEX notifications_inbox ON notifications(user_id, created_at DESC, id DESC);
