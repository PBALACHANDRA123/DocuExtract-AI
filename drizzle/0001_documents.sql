CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  invoice TEXT NOT NULL,
  date TEXT NOT NULL,
  currency TEXT NOT NULL,
  vendor TEXT NOT NULL DEFAULT '',
  reference TEXT NOT NULL DEFAULT '',
  items TEXT NOT NULL,
  subtotal_cents INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,
  source_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS documents_owner_created ON documents(owner_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS documents_owner_hash ON documents(owner_id, source_hash);
