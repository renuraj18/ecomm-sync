-- SKUs the extension has looked up on Meesho's inventory search, so ones
-- Meesho can't find aren't searched again on every sync.
CREATE TABLE price_lookups (
  firm TEXT NOT NULL,
  sku TEXT NOT NULL,
  tried_at TEXT NOT NULL,
  PRIMARY KEY (firm, sku)
);
