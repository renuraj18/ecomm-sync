-- Other codes a courier label or seller site can show for an order, such as Flipkart's shipment id (G-...).
CREATE TABLE order_codes (
  firm TEXT NOT NULL,
  code TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  PRIMARY KEY (firm, code)
);
CREATE INDEX order_codes_order ON order_codes (firm, sub_order_id);
