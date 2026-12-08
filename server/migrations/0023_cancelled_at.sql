-- When an order first became Cancelled. updated_at changes on every read, so it cannot date a cancellation.
ALTER TABLE orders ADD COLUMN cancelled_at TEXT;
-- Existing cancelled orders: best available date (their last update). Later reads may have moved it.
UPDATE orders SET cancelled_at = updated_at WHERE status = 'Cancelled' AND cancelled_at IS NULL;
