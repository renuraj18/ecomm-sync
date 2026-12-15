-- The product photo of an order, as a link to the seller site's image server. Kept
-- apart from orders, so learning a photo never queues an order for the sheet again.
CREATE TABLE order_images (
  firm TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  url TEXT NOT NULL,
  PRIMARY KEY (firm, sub_order_id)
);
