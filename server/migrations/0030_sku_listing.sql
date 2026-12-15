-- The marketplace's own ID of each seller SKU: the Meesho catalog ID, the
-- Flipkart FSN or the Amazon ASIN. Learned from the panel responses the
-- extension sends (typed = 0), or typed on the SKUs tab (typed = 1), which a
-- later read never replaces. product_id: Meesho's product ID, which is also in
-- an order's photo link, so an order SKU can find its catalog by its photo.
CREATE TABLE IF NOT EXISTS sku_listing (
  platform TEXT NOT NULL,
  firm TEXT NOT NULL,
  sku TEXT NOT NULL COLLATE NOCASE,
  listing_id TEXT NOT NULL,
  product_id TEXT,
  typed INTEGER NOT NULL DEFAULT 0,
  at TEXT NOT NULL,  -- when it was learned or typed
  PRIMARY KEY (platform, firm, sku)
);
CREATE INDEX IF NOT EXISTS sku_listing_product ON sku_listing (platform, firm, product_id);
