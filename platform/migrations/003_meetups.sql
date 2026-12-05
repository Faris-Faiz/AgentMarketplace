CREATE TABLE meetup_options (
  deal_id uuid NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  slot_id uuid NOT NULL REFERENCES slots(id) ON DELETE CASCADE,
  venue text NOT NULL,
  time_zone text NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (deal_id, slot_id)
);

CREATE TABLE meetups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deal_id uuid NOT NULL REFERENCES deals(id),
  slot_id uuid NOT NULL REFERENCES slots(id),
  venue text NOT NULL,
  time_zone text NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'canceled')),
  booking_version integer NOT NULL DEFAULT 1,
  cancel_reason text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE UNIQUE INDEX meetups_confirmed_deal ON meetups(deal_id) WHERE status = 'confirmed';
CREATE UNIQUE INDEX meetups_confirmed_slot ON meetups(slot_id) WHERE status = 'confirmed';

CREATE TABLE meetup_calendar_outbox (
  meetup_id uuid NOT NULL REFERENCES meetups(id),
  user_id uuid NOT NULL REFERENCES accounts(id),
  booking_version integer NOT NULL,
  event_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('upsert', 'cancel')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (meetup_id, user_id, booking_version)
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES accounts(id),
  meetup_id uuid NOT NULL REFERENCES meetups(id),
  kind text NOT NULL CHECK (kind IN ('meetup.confirmed', 'meetup.canceled')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz,
  UNIQUE (user_id, meetup_id, kind)
);

CREATE INDEX notifications_inbox ON notifications(user_id, created_at DESC, id DESC);
