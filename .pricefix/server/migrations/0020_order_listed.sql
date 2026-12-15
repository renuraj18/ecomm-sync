-- When a Flipkart order was last on one of its open order lists. The row with an
-- empty sub_order_id holds when a sync last read a whole list for that firm.
CREATE TABLE order_listed (
  firm TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  at TEXT NOT NULL,  -- ISO time
  PRIMARY KEY (firm, sub_order_id)
);
