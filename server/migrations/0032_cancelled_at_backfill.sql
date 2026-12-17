-- Orders first seen already cancelled never got a cancellation time, so the
-- Orders tab "Cancelled today" list left them out. Use the time they were synced.
UPDATE orders SET cancelled_at = updated_at WHERE status = 'Cancelled' AND cancelled_at IS NULL;
