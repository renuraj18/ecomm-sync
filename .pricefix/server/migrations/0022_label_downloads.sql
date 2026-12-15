-- Whether Meesho's label is downloaded for an order, as its Ready to Ship tab shows.
-- Kept apart from orders, so a sync only refreshes this flag.
CREATE TABLE label_downloads (
  firm TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  downloaded INTEGER NOT NULL CHECK (downloaded IN (0, 1)),
  seen_at TEXT NOT NULL,
  PRIMARY KEY (firm, sub_order_id)
);
