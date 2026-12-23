-- What Meesho pays for each order it shipped, as its own payment lists show it.
CREATE TABLE order_payments (
  firm TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  amount REAL NOT NULL,            -- to the bank, after Meesho's charges, TCS and TDS
  state TEXT NOT NULL,             -- pending or paid
  pay_date TEXT,                   -- NULL while no payout day is set
  at TEXT NOT NULL,
  PRIMARY KEY (firm, sub_order_id)
);

-- Past payout days read to the end; they don't change, so they are read once.
CREATE TABLE payment_days_read (
  firm TEXT NOT NULL,
  day TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (firm, day)
);
