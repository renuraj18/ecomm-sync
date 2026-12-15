-- When an order became Shipped (ISO, UTC). Set on the first Shipped save, kept while it stays Shipped.
ALTER TABLE orders ADD COLUMN shipped_at TEXT;
