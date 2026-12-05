// GET /api/search?q=  Articles matching a search.
//   exact   the article whose name or alternate name is exactly the search, if any
//   lookup  'declined' or 'unknown' when this search was already looked into and has no
//           article; null when /api/lookup is worth trying
import { database, getLookup, search } from '../../server/db.js';
import { ApiError, handler, json } from '../../server/http.js';
import { cleanQuery } from '../../server/text.js';
import { lookupState } from '../../server/lookup.js';

export const onRequestGet = handler(async ({ request, env }) => {
  const query = cleanQuery(new URL(request.url).searchParams.get('q'));
  if (!query) throw new ApiError(400, 'query_required');
  const db = await database(env);
  const found = await search(db, query);
  const row = found.exact || !found.key ? null : await getLookup(db, found.key);
  const lookup = lookupState(row);
  // Why it was declined. The page shows it to the owner only.
  const lookupNote = lookup === 'declined' && row.note ? row.note : null;
  return json({ query, exact: found.exact, results: found.results, lookup, lookupNote });
});
