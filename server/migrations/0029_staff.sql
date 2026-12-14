-- Staff who sign in to the order board and scan station with their own PIN.
-- pin_hash: SHA-256 of "staff-pin:" + the 4-digit PIN; a PIN belongs to one person only.
-- can_stock: may press In stock / No stock / Found stock. can_move: may drag or "Move to" an order.
CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pin_hash TEXT NOT NULL UNIQUE,
  can_stock INTEGER NOT NULL DEFAULT 1,
  can_move INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

-- One row per phone a staff member signed in on. Only the token's hash is kept.
CREATE TABLE IF NOT EXISTS staff_sessions (
  token_hash TEXT PRIMARY KEY,
  staff_id INTEGER NOT NULL,
  device TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS staff_sessions_staff ON staff_sessions (staff_id);

-- Wrong PINs, counted per phone (its device id) and per network address, so guessing gets locked out.
CREATE TABLE IF NOT EXISTS pin_tries (
  key TEXT PRIMARY KEY,
  fails INTEGER NOT NULL,
  first_at TEXT NOT NULL,
  locked_until TEXT
);

-- Who took each order step: a staff member's name, or 'Admin'. NULL for older rows and the sync.
ALTER TABLE order_events ADD COLUMN who TEXT;
