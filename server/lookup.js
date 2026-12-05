// Looking into a search with no article yet: check again, reuse an earlier answer, or have
// the writer look into it.
import { getLookup, getMeme, search, setLookup, toCard } from './db.js';
import { writeArticle } from './writer.js';

// A search that wasn't a meme can be looked into again after a while, since new memes
// appear all the time. A declined one stays declined.
const UNKNOWN_RETRY_MS = 3 * 24 * 60 * 60 * 1000;

// Searches being looked into right now, so a double submit doesn't write two articles.
const inFlight = new Map();

export function lookupState(row) {
  if (!row) return null;
  if (row.outcome === 'declined') return 'declined';
  if (row.outcome === 'unknown' && row.created_at > Date.now() - UNKNOWN_RETRY_MS) return 'unknown';
  return null;
}

async function run(env, db, query) {
  const found = await search(db, query);
  if (found.exact) {
    const meme = await getMeme(db, found.exact.slug);
    if (meme) return { status: 'article', meme, card: found.exact };
  }

  const earlier = await getLookup(db, found.key);
  const state = lookupState(earlier);
  if (state) return { status: state };
  if (earlier && earlier.outcome === 'article' && earlier.slug) {
    const meme = await getMeme(db, earlier.slug);
    if (meme) return { status: 'article', meme, card: toCard(meme, query) };
  }

  const outcome = await writeArticle(env, db, query);
  await setLookup(db, found.key, outcome.status, outcome.meme ? outcome.meme.slug : null);
  return outcome;
}

export function lookUp(env, db, query) {
  const key = query.toLowerCase();
  if (!inFlight.has(key)) {
    inFlight.set(key, run(env, db, query).finally(() => inFlight.delete(key)));
  }
  return inFlight.get(key);
}
