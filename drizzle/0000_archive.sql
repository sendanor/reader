CREATE TABLE feeds (
  id INTEGER PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  title TEXT,
  label TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  etag TEXT,
  last_modified TEXT,
  checked_at TEXT,
  synced_at TEXT,
  error TEXT,
  lease TEXT,
  lease_until INTEGER,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE articles (
  id TEXT PRIMARY KEY NOT NULL,
  feed_id INTEGER NOT NULL REFERENCES feeds(id),
  source_key TEXT NOT NULL,
  url TEXT,
  title TEXT NOT NULL,
  published_at TEXT,
  archived_at TEXT NOT NULL,
  source_text TEXT NOT NULL,
  source_search TEXT NOT NULL,
  summary TEXT,
  summary_search TEXT,
  summary_updated_at TEXT,
  summary_updated_by TEXT,
  summary_revision INTEGER NOT NULL DEFAULT 0,
  UNIQUE (feed_id, source_key)
);
--> statement-breakpoint
CREATE INDEX articles_by_date ON articles (COALESCE(published_at, archived_at) DESC, id DESC);
--> statement-breakpoint
CREATE INDEX articles_by_feed ON articles (feed_id, COALESCE(published_at, archived_at) DESC, id DESC);
