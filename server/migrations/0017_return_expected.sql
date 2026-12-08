-- The day a returning parcel is expected back, as the seller site says it.
CREATE TABLE order_expected (
  firm TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  date TEXT NOT NULL,  -- 30-Dec-2026
  PRIMARY KEY (firm, sub_order_id)
);
