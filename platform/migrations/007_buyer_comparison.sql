ALTER TABLE negotiations ADD COLUMN buyer_request_revision integer CHECK (buyer_request_revision > 0);
-- An open negotiation belongs to the active revision. An unedited request has only one revision.
UPDATE negotiations SET buyer_request_revision =
  (SELECT revision FROM buyer_requests WHERE id = negotiations.buyer_request_id)
WHERE status = 'open' OR buyer_request_id IN (SELECT id FROM buyer_requests WHERE revision = 1);
CREATE INDEX negotiations_request_revision_listing ON negotiations (buyer_request_id, buyer_request_revision, listing_id);

CREATE TABLE buyer_comparison (
  request_id text COLLATE NOCASE NOT NULL REFERENCES buyer_requests(id),
  request_revision integer NOT NULL CHECK (request_revision > 0),
  listing_id text COLLATE NOCASE NOT NULL REFERENCES listings(id),
  budget_minor integer NOT NULL CHECK (budget_minor > 0),
  outcome text NOT NULL CHECK (outcome IN ('firm_offer','attribute_unverified','attribute_mismatch','declined','not_selected','over_budget','expired')),
  required_attribute text,
  offer_id text COLLATE NOCASE REFERENCES offers(id),
  PRIMARY KEY (request_id, request_revision, listing_id)
) STRICT;
