-- Applied with: wrangler d1 migrations apply <database_name>
-- (add --remote for the real Cloudflare database; without it, the local dev DB)

CREATE TABLE IF NOT EXISTS hits (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  ts       TEXT,
  referer  TEXT,
  ua       TEXT,
  ip       TEXT,
  lure     TEXT,
  path     TEXT,
  country  TEXT,
  asn      INTEGER,
  as_org   TEXT,
  tls      TEXT,
  http     TEXT,
  colo     TEXT
);

CREATE INDEX IF NOT EXISTS idx_hits_ts ON hits (ts);
