-- What staff say about an order that still has to ship. Kept apart from orders,
-- so a sync never overwrites it.
CREATE TABLE order_marks (
  firm TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  mark TEXT NOT NULL CHECK (mark IN ('packed', 'nostock')),
  marked_at TEXT NOT NULL,
  PRIMARY KEY (firm, sub_order_id)
);
