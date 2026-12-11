-- The clock time (India, HH:MM) an order was placed. Kept apart from orders, like
-- order_images, so learning it never queues an order for the sheet again.
CREATE TABLE order_times (
  firm TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  time TEXT NOT NULL,
  PRIMARY KEY (firm, sub_order_id)
);
