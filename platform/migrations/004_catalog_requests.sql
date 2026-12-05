ALTER TABLE buyer_requests ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 2147483647);
ALTER TABLE buyer_requests ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','canceled','closed'));
