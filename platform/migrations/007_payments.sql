CREATE TABLE payments (
  deal_id text COLLATE NOCASE PRIMARY KEY REFERENCES deals(id),
  stripe_session_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
  amount_minor integer NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL,
  paid_at text
) STRICT;
