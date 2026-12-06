-- The SKU master (first built in meesho-pnl): products with a cost, master SKUs
-- under them, and the seller-site SKUs mapped to those.
CREATE TABLE sku_product (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  variety TEXT NOT NULL DEFAULT '',
  cost REAL
);

CREATE TABLE sku_master (
  code TEXT PRIMARY KEY COLLATE NOCASE,
  product_id INTEGER NOT NULL,
  colour TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'single',
  components TEXT NOT NULL DEFAULT '[]', -- combo parts: [{ code, qty }]
  cost REAL                              -- NULL = from the product, or the parts
);

-- One seller-site SKU of one firm → one master SKU.
CREATE TABLE sku_map (
  platform TEXT NOT NULL,
  firm TEXT NOT NULL,
  sku TEXT NOT NULL COLLATE NOCASE,
  master_code TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY (platform, firm, sku)
);
