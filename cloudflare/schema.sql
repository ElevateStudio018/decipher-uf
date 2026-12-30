-- D1-databas för decipheruf.se (Cloudflare). Ersätter Supabase.
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  order_no TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  product TEXT NOT NULL DEFAULT 'Valborgsmordet',
  qty INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 10),
  unit_price INTEGER NOT NULL,
  shipping INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  address TEXT NOT NULL,
  address2 TEXT,
  zip TEXT NOT NULL,
  city TEXT NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'test' CHECK (payment_status IN ('test','väntar','betald','misslyckad')),
  status TEXT NOT NULL DEFAULT 'ny' CHECK (status IN ('ny','skickad')),
  shipped_at TEXT,
  shipped_by TEXT,
  stripe_session_id TEXT,
  paid_at TEXT
);
CREATE INDEX IF NOT EXISTS orders_created_at_idx ON orders (created_at DESC);
CREATE TABLE IF NOT EXISTS admins (
  username TEXT PRIMARY KEY,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  iterations INTEGER NOT NULL DEFAULT 100000,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  name TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ny' CHECK (status IN ('ny','publicerad','dold')),
  reviewed_at TEXT,
  reviewed_by TEXT
);
CREATE INDEX IF NOT EXISTS reviews_status_idx ON reviews (status, created_at DESC);
-- Rabattkoder. kind 'fri_frakt' = frakten blir 0 kr. Koden jämförs utan hänsyn till stora/små bokstäver.
CREATE TABLE IF NOT EXISTS discount_codes (
  code TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'fri_frakt' CHECK (kind IN ('fri_frakt')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- ALTER TABLE orders ADD COLUMN discount_code TEXT;   (kördes 2026-12-30)
-- INSERT INTO discount_codes (code) VALUES ('FRAKTFRITT123');
