-- An agent's private reasoning is visible only to its own side of the negotiation.
ALTER TABLE negotiation_events ADD COLUMN visible_to text NOT NULL DEFAULT 'both'
  CHECK (visible_to IN ('both', 'buyer', 'seller'));
