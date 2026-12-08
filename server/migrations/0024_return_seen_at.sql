-- When the sync first saw each return (ISO, UTC). The return day alone came from the site; this is the time.
ALTER TABLE order_returns ADD COLUMN seen_at TEXT;
