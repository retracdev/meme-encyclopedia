// Looking into a search with no page yet: check again, reuse an earlier answer, or have the
// writer look into it. Results go out through emit() as they happen (see server/writer.js).
import { getLookup, getMeme, search, setLookup, toCard } from './db.js';
import { writeArticle } from './writer.js';

// A search that wasn't a meme can be looked into again after a while, since new memes
// appear all the time. A declined one stays declined.
const UNKNOWN_RETRY_MS = 3 * 24 * 60 * 60 * 1000;

// Searches being looked into right now, so a double submit doesn't write two pages.
const inFlight = new Map();

export function lookupState(row) {
  if (!row) return null;
  if (row.outcome === 'declined') return 'declined';
  if (row.outcome === 'unknown' && row.created_at > Date.now() - UNKNOWN_RETRY_MS) return 'unknown';
  return null;
}

// Answers from what's already known. Returns true if it emitted an answer.
async function answerKnown(db, query, emit) {
  const found = await search(db, query);
  if (found.exact) {
    const meme = await getMeme(db, found.exact.slug);
    if (meme) {
      emit({ type: 'article', meme, card: found.exact });
      return true;
    }
  }
  const earlier = await getLookup(db, found.key);
  const state = lookupState(earlier);
  if (state) {
    emit({ type: state });
    return true;
  }
  if (earlier && earlier.outcome === 'article' && earlier.slug) {
    const meme = await getMeme(db, earlier.slug);
    if (meme) {
      emit({ type: 'article', meme, card: toCard(meme, query) });
      return true;
    }
  }
  return false;
}

export async function lookUp(env, db, query, emit) {
  if (await answerKnown(db, query, emit)) return;
  const { key } = await search(db, query, 1);

  // Someone is already looking into this: wait for them, then answer from what they saved.
  if (inFlight.has(key)) {
    await inFlight.get(key).catch(() => {});
    if (await answerKnown(db, query, emit)) return;
  }

  const work = writeArticle(env, db, query, emit).then((outcome) => setLookup(db, key, outcome.status, outcome.slug || null));
  inFlight.set(key, work);
  try {
    await work;
  } finally {
    inFlight.delete(key);
  }
}
