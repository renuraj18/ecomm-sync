-- Settings edited on the admin page (JSON values).
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Firms (one per Meesho account) and the sheet tab each one writes to.
CREATE TABLE firms (
  name TEXT PRIMARY KEY,
  sheet_tab TEXT NOT NULL,
  store_id TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

-- Devices: one per Chrome profile. Created on the admin page with a one-time
-- pairing code; the extension trades the code for a device key. Only hashes are stored.
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  firm TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  pair_code_hash TEXT UNIQUE,
  pair_expires_at TEXT,
  key_hash TEXT UNIQUE,
  created_at TEXT NOT NULL,
  paired_at TEXT,
  last_seen_at TEXT,
  revoked_at TEXT
);

-- Raw panel responses, kept for a few weeks so the extractor can be tuned.
CREATE TABLE captures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  firm TEXT NOT NULL,
  device_id TEXT NOT NULL,
  page_url TEXT NOT NULL,
  api_url TEXT NOT NULL,
  body_hash TEXT NOT NULL,
  body TEXT NOT NULL,
  orders_found INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (firm, body_hash)
);
CREATE INDEX captures_firm_created ON captures (firm, created_at);

-- One row per Meesho sub-order, per firm.
CREATE TABLE orders (
  firm TEXT NOT NULL,
  sub_order_id TEXT NOT NULL,
  sku TEXT,
  product TEXT,
  size TEXT,
  qty INTEGER,
  price REAL,
  order_date TEXT,
  dispatch_date TEXT,
  status TEXT,
  status_rank INTEGER NOT NULL DEFAULT 0,
  courier TEXT,
  awb TEXT,
  ad_order INTEGER NOT NULL DEFAULT 0,
  breaching INTEGER NOT NULL DEFAULT 0,
  delivery_status TEXT,
  return_type TEXT,
  courier_return_charge REAL,
  customer_return_charge REAL,
  claim_raised TEXT,
  claim_status TEXT,
  dirty INTEGER NOT NULL DEFAULT 1,
  sheet_notes TEXT,
  updated_at TEXT NOT NULL,
  synced_at TEXT,
  PRIMARY KEY (firm, sub_order_id)
);
CREATE INDEX orders_dirty ON orders (firm, dirty);

-- Meesho prices seen on the inventory pages, used when an order has no price.
CREATE TABLE prices (
  firm TEXT NOT NULL,
  sku TEXT NOT NULL,
  size TEXT NOT NULL DEFAULT '',
  price REAL NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (firm, sku, size)
);

CREATE TABLE sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  firm TEXT NOT NULL,
  trigger TEXT NOT NULL DEFAULT 'manual',
  started_at TEXT NOT NULL,
  finished_at TEXT,
  cells_updated INTEGER NOT NULL DEFAULT 0,
  rows_appended INTEGER NOT NULL DEFAULT 0,
  error TEXT
);

CREATE TABLE locks (
  name TEXT PRIMARY KEY,
  until TEXT NOT NULL
);

-- Starting configuration (change it on the admin page).
INSERT INTO settings (key, value, updated_at) VALUES
  ('sheet_id', '"152aB8kv2hO0CnY195n8XyyQxiWux9KPL6Q-3SGyBKOo"', datetime('now'));
INSERT INTO firms (name, sheet_tab, created_at) VALUES
  ('Shanthi Boutique', 'Shanthiboutique Meesho Sync', datetime('now')),
  ('Key2Global', 'Key2Global Meesho Sync', datetime('now'));
