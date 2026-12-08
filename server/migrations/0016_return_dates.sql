-- The day each return was raised, for the weekly return charts. Kept apart from
-- orders, so learning it never queues an order for the sheet again.
CREATE TABLE order_returns (
  firm TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  date TEXT NOT NULL,  -- 30-Nov-2026
  PRIMARY KEY (firm, sub_order_id)
);
