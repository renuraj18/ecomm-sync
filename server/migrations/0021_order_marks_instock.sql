-- "instock": the order has stock but is not packed yet. With no row, an order is
-- unpacked and has no stock, so the table is rebuilt to allow the new mark.
CREATE TABLE order_marks_new (
  firm TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  mark TEXT NOT NULL CHECK (mark IN ('packed', 'nostock', 'instock')),
  marked_at TEXT NOT NULL,
  PRIMARY KEY (firm, sub_order_id)
);
INSERT INTO order_marks_new (firm, sub_order_id, mark, marked_at) SELECT firm, sub_order_id, mark, marked_at FROM order_marks;
DROP TABLE order_marks;
ALTER TABLE order_marks_new RENAME TO order_marks;
