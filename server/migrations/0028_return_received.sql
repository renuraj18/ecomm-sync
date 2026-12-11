-- The day a returning parcel reached the seller, as the seller site says it (Meesho's delivered
-- date, Flipkart's return completed time, Amazon's close date). Reports count returns on this day.
CREATE TABLE IF NOT EXISTS order_received (
  firm TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  date TEXT NOT NULL,  -- 11-Dec-2026
  PRIMARY KEY (firm, sub_order_id)
);
