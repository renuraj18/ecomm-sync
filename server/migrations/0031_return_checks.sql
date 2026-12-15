-- Our own check of each return: when a staff member scanned the parcel in, and their notes on it.
-- Kept apart from orders, so a scan or a note never queues an order for the sheet again.
CREATE TABLE IF NOT EXISTS return_checks (
  firm TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  received_at TEXT,          -- ISO, UTC; NULL when not scanned in (or undone)
  received_by TEXT,
  note TEXT,
  tags TEXT,                 -- JSON array of quick notes, e.g. ["Damaged"]
  note_by TEXT,
  note_at TEXT,
  PRIMARY KEY (firm, sub_order_id)
);
CREATE INDEX IF NOT EXISTS return_checks_received ON return_checks (received_at);
