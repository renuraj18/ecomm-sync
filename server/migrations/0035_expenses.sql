-- Rent, salaries, bills and other costs that are not part of an order, typed on the Profit and loss tab.
CREATE TABLE expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,              -- rent, salary, electricity or other
  name TEXT NOT NULL DEFAULT '',
  amount REAL NOT NULL,            -- rupees: a month's amount, or the whole of a one-day cost
  how TEXT NOT NULL,               -- monthly, month (that month only) or day
  from_month TEXT,                 -- YYYY-MM; NULL for a one-day cost
  until_month TEXT,                -- last month of a monthly cost; NULL while it keeps going
  day TEXT,                        -- YYYY-MM-DD of a one-day cost
  firm TEXT,                       -- NULL: shared equally by the active firms
  updated_at TEXT NOT NULL
);
