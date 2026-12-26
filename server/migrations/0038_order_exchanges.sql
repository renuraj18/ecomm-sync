-- Pieces sent out in exchange for one the customer returns. Meesho lists an exchange under the
-- original sale's sub-order number, so it is kept here and the sale itself is left alone.
CREATE TABLE order_exchanges (
  firm TEXT NOT NULL,
  id TEXT NOT NULL,            -- Meesho's own id: <sub-order>_EXCHANGE_<number>
  sub_order_id TEXT NOT NULL,  -- the original sale
  date TEXT,                   -- 21-Dec-2026, the day the exchange was raised
  qty INTEGER NOT NULL,
  cancelled INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (firm, id)
);
