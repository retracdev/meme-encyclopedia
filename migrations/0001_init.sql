-- Same schema server/db.js creates on first use. Applying this is optional:
--   bun run db:migrate
CREATE TABLE IF NOT EXISTS memes (
  slug TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  data TEXT NOT NULL,
  search_text TEXT NOT NULL DEFAULT '',
  year INTEGER,
  views INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memes_created ON memes(created_at DESC);

CREATE TABLE IF NOT EXISTS aliases (
  alias_key TEXT PRIMARY KEY,
  alias TEXT NOT NULL,
  slug TEXT NOT NULL REFERENCES memes(slug) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS aliases_slug ON aliases(slug);

CREATE TABLE IF NOT EXISTS lookups (
  query_key TEXT PRIMARY KEY,
  outcome TEXT NOT NULL,
  slug TEXT,
  note TEXT,
  created_at INTEGER NOT NULL
);
