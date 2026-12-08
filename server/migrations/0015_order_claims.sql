-- What Meesho says about a claim: the ticket, its latest reply and how long a
-- rejected one can be reopened. Kept apart from orders, so a new reply never
-- queues an order for the sheet again.
CREATE TABLE order_claims (
  firm TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  ticket TEXT,
  status TEXT NOT NULL,
  issue TEXT,
  reply TEXT,
  reopen_till TEXT,                  -- 12-Dec-2026
  can_reopen INTEGER NOT NULL DEFAULT 0,
  updated TEXT NOT NULL DEFAULT '',  -- Meesho's own change time
  PRIMARY KEY (firm, sub_order_id)
);
