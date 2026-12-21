CREATE TABLE IF NOT EXISTS digests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL UNIQUE,
  generated_at TEXT,
  also_notable TEXT,
  short_day INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  digest_id INTEGER NOT NULL,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  author TEXT NOT NULL,
  summary TEXT NOT NULL,
  why_it_matters TEXT NOT NULL,
  topic TEXT NOT NULL,
  caveats TEXT,
  caveat_note TEXT,
  engagement TEXT,
  media_thumbnail_url TEXT,
  UNIQUE (digest_id, url)
);

CREATE INDEX IF NOT EXISTS idx_items_digest ON items (digest_id, position);
CREATE INDEX IF NOT EXISTS idx_items_url ON items (url);

CREATE TABLE IF NOT EXISTS item_state (
  url TEXT PRIMARY KEY,
  read_at TEXT,
  saved_at TEXT
);
