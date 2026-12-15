-- A selling price typed on the SKUs tab; it wins over the price seen on orders.
CREATE TABLE sku_price (
  platform TEXT NOT NULL,
  firm TEXT NOT NULL,
  sku TEXT NOT NULL COLLATE NOCASE,
  price REAL NOT NULL,
  PRIMARY KEY (platform, firm, sku)
);
