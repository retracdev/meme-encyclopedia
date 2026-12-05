// Looking into a search with no page yet: check again, reuse an earlier answer, or have the
// writer look into it. Results go out through emit() as they happen (see server/writer.js).
import { claimLookup, getLookup, getMeme, search, setLookup, toCard } from './db.js';
import { writeArticle } from './writer.js';

// A search that wasn't a meme can be looked into again after a while, since new memes
// appear all the time. A declined one stays declined.
const UNKNOWN_RETRY_MS = 3 * 24 * 60 * 60 * 1000;
// A lookup marked 'working' for longer than this is assumed to have died.
const WORKING_STALE_MS = 3 * 60 * 1000;
const POLL_MS = 1500;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function lookupState(row) {
  if (!row) return null;
  if (row.outcome === 'declined') return 'declined';
  if (row.outcome === 'unknown' && row.created_at > Date.now() - UNKNOWN_RETRY_MS) return 'unknown';
  return null;
}

// Answers from what's already known. Returns true if it emitted an answer.
async function answerKnown(db, query, emit, override = false) {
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
  if (state && !(override && state === 'declined')) {
    emit(state === 'declined' ? { type: state, reason: earlier.note || null } : { type: state });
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

// override: the owner asked to look into a declined search anyway. The earlier decline is
// ignored and Gemini isn't allowed to decline it again.
export async function lookUp(env, db, query, emit, { override = false } = {}) {
  if (await answerKnown(db, query, emit, override)) return;
  const { key } = await search(db, query, 1);

  // Someone else is already looking into this (a double submit, or another tab). Wait for
  // their answer in the database, then use it. Requests can't share promises in Workers.
  while (!(await claimLookup(db, key, WORKING_STALE_MS))) {
    await sleep(POLL_MS);
    const row = await getLookup(db, key);
    if (row && row.outcome !== 'working' && (await answerKnown(db, query, emit, override))) return;
  }

  let outcome;
  try {
    outcome = await writeArticle(env, db, query, emit, { override });
  } catch (error) {
    // Let the next search try again straight away.
    await setLookup(db, key, 'failed').catch(() => {});
    throw error;
  }
  await setLookup(db, key, outcome.status, outcome.slug || null, outcome.reason || null);
}
