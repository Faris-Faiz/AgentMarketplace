UPDATE buyer_requests SET status = 'closed', revision = revision + 1
WHERE status = 'active' AND id IN (SELECT n.buyer_request_id FROM negotiations n
  JOIN offers o ON o.negotiation_id = n.id JOIN deals d ON d.offer_id = o.id);

UPDATE approvals SET status = 'stale' WHERE status = 'pending' AND offer_id IN (
  SELECT o.id FROM offers o JOIN negotiations n ON n.id = o.negotiation_id
  JOIN buyer_requests r ON r.id = n.buyer_request_id WHERE r.status = 'closed'
);
UPDATE negotiations SET status = 'closed', revision = revision + 1, close_reason = 'buyer_request_closed'
WHERE status = 'open' AND buyer_request_id IN (SELECT id FROM buyer_requests WHERE status = 'closed');
