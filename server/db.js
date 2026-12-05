// Storage in Cloudflare D1 (binding: DB).
//
//   memes    one row per article. `data` holds the whole article as JSON.
//   aliases  every name a meme goes by (its title, alternate names, and any search that
//            led to it), so searching an alternate name finds the article.
//   lookups  searches that have already been looked into, so a search that was declined or
//            isn't a meme doesn't get looked into again every time.
//
// The tables are created on first use, so linking an empty database is enough.
// migrations/0001_init.sql has the same schema for anyone who prefers to apply it by hand.
import { ApiError } from './http.js';
import { escapeLike, normalize, searchKey } from './text.js';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS memes (
    slug TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    data TEXT NOT NULL,
    search_text TEXT NOT NULL DEFAULT '',
    year INTEGER,
    views INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS memes_created ON memes(created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS aliases (
    alias_key TEXT PRIMARY KEY,
    alias TEXT NOT NULL,
    slug TEXT NOT NULL REFERENCES memes(slug) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS aliases_slug ON aliases(slug)`,
  `CREATE TABLE IF NOT EXISTS lookups (
    query_key TEXT PRIMARY KEY,
    outcome TEXT NOT NULL,
    slug TEXT,
    created_at INTEGER NOT NULL
  )`,
];

const ready = new WeakMap(); // DB binding -> schema promise

export function database(env) {
  const db = env.DB;
  if (!db) throw new ApiError(503, 'database_unavailable');
  if (!ready.has(db)) {
    ready.set(db, db.batch(SCHEMA.map((sql) => db.prepare(sql))).catch((error) => {
      ready.delete(db);
      throw error;
    }));
  }
  return ready.get(db).then(() => db);
}

function parse(row) {
  try {
    return JSON.parse(row.data);
  } catch {
    return null;
  }
}

// The short form used in search results and lists.
export function toCard(article, matchedAlias = null) {
  return {
    slug: article.slug,
    title: article.title,
    type: article.type || null,
    year: article.year || null,
    summary: article.summary,
    tags: article.tags || [],
    aliases: article.aliases || [],
    cover: article.cover || null,
    matchedAlias,
  };
}

export async function getMeme(db, slug) {
  const row = await db.prepare('SELECT data FROM memes WHERE slug = ?').bind(slug).first();
  return row ? parse(row) : null;
}

export function countView(db, slug) {
  return db.prepare('UPDATE memes SET views = views + 1 WHERE slug = ?').bind(slug).run();
}

export async function recent(db, limit = 12) {
  const { results } = await db.prepare('SELECT data FROM memes ORDER BY created_at DESC LIMIT ?').bind(limit).all();
  return results.map(parse).filter(Boolean).map((a) => toCard(a));
}

export async function count(db) {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM memes').first();
  return row ? row.n : 0;
}

// Finds articles for a search. `exact` is the article whose name (or one of its other
// names) is exactly what was typed, if any.
export async function search(db, query, limit = 20) {
  const key = searchKey(query);
  if (!key) return { key, exact: null, results: [] };
  const like = '%' + escapeLike(key) + '%';
  const prefix = escapeLike(key) + '%';
  const { results } = await db.prepare(`
    SELECT m.data AS data,
      MIN(CASE
        WHEN a.alias_key = ?1 THEN 0
        WHEN a.alias_key LIKE ?2 ESCAPE '\\' THEN 1
        WHEN a.alias_key LIKE ?3 ESCAPE '\\' THEN 2
        ELSE 3 END) AS rank,
      (SELECT x.alias FROM aliases x WHERE x.slug = m.slug AND x.alias_key = ?1) AS matched
    FROM memes m JOIN aliases a ON a.slug = m.slug
    WHERE a.alias_key LIKE ?3 ESCAPE '\\' OR m.search_text LIKE ?3 ESCAPE '\\'
      -- A page whose name is a whole word or phrase inside the search: "67 kids" finds "67".
      -- Keys only ever hold letters, numbers and single spaces, so they're safe in LIKE.
      OR (length(a.alias_key) >= 2 AND (' ' || ?1 || ' ') LIKE ('% ' || a.alias_key || ' %'))
    GROUP BY m.slug
    ORDER BY rank, m.views DESC, m.created_at DESC
    LIMIT ?4`).bind(key, prefix, like, limit).all();

  let exact = null;
  const cards = [];
  for (const row of results) {
    const article = parse(row);
    if (!article) continue;
    // Only call it out when they searched a different name from the title.
    const alias = row.matched && normalize(row.matched) !== normalize(article.title) ? row.matched : null;
    const card = toCard(article, alias);
    if (row.rank === 0 && !exact) exact = card;
    cards.push(card);
  }
  return { key, exact, results: cards };
}

// Pages that look like they could be the same meme as any of these names.
export async function similarPages(db, names, limit = 8) {
  const seen = new Map();
  for (const name of names.slice(0, 10)) {
    for (const card of (await search(db, name, 5)).results) {
      if (!seen.has(card.slug)) seen.set(card.slug, card);
    }
  }
  return [...seen.values()].slice(0, limit);
}

export async function slugTaken(db, slug) {
  return Boolean(await db.prepare('SELECT 1 FROM memes WHERE slug = ?').bind(slug).first());
}

// Points more names at an article. A name already used by another article keeps its
// first owner.
export async function addAliases(db, slug, names) {
  const seen = new Set();
  const statements = [];
  for (const name of names) {
    const key = searchKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    statements.push(db.prepare('INSERT OR IGNORE INTO aliases (alias_key, alias, slug) VALUES (?, ?, ?)')
      .bind(key, String(name).trim().slice(0, 120), slug));
  }
  if (statements.length) await db.batch(statements);
}

export async function saveMeme(db, article, extraNames = []) {
  const searchText = normalize([
    article.title, ...article.aliases, ...article.tags, article.type, article.summary,
  ].join(' ')).slice(0, 4000);
  await db.prepare(`INSERT INTO memes (slug, title, data, search_text, year, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(article.slug, article.title, JSON.stringify(article), searchText, article.year || null, article.createdAt)
    .run();
  await addAliases(db, article.slug, [article.title, ...article.aliases, ...extraNames]);
}

export async function getLookup(db, key) {
  return db.prepare('SELECT outcome, slug, created_at FROM lookups WHERE query_key = ?').bind(key).first();
}

export async function setLookup(db, key, outcome, slug = null) {
  await db.prepare(`INSERT INTO lookups (query_key, outcome, slug, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(query_key) DO UPDATE SET outcome = excluded.outcome, slug = excluded.slug, created_at = excluded.created_at`)
    .bind(key, outcome, slug, Date.now()).run();
}
