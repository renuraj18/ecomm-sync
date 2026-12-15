-- IF NOT EXISTS: a local database may already have these tables from an earlier trial build.
-- The order workflow: New -> Stock -> Label -> Pack. One row per order that has
-- left New. stock: 'in' or 'none' (on hold); NULL = not checked yet (New).
-- label_at: the label's first scan. packed_at: the label's second scan, while packing.
-- pulled_at: a packed order that was cancelled has been taken out of the pickup pile.
CREATE TABLE IF NOT EXISTS order_steps (
  firm TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  stock TEXT CHECK (stock IN ('in', 'none')),
  stock_at TEXT,
  label_at TEXT,
  packed_at TEXT,
  pulled_at TEXT,
  PRIMARY KEY (firm, sub_order_id)
);

-- Every step, undo and repeated scan, so a card can show its history and how often it was scanned.
CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  firm TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  event TEXT NOT NULL,
  source TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS order_events_order ON order_events (firm, sub_order_id);

-- Carry over the old marks. A packed order had its label, so it goes straight to Pack.
INSERT OR IGNORE INTO order_steps (firm, sub_order_id, stock, stock_at, label_at, packed_at)
  SELECT firm, sub_order_id,
    CASE mark WHEN 'nostock' THEN 'none' ELSE 'in' END,
    marked_at,
    CASE WHEN mark = 'packed' THEN marked_at END,
    CASE WHEN mark = 'packed' THEN marked_at END
  FROM order_marks;
-- order_marks is no longer read or written; it is kept only so this change can be rolled back.
