// POST /api/lookup { q }  Looks further into a search that has no article yet.
// Answers { status: 'article', meme, card } | { status: 'declined' } | { status: 'unknown' }.
import { database } from '../../server/db.js';
import { ApiError, handler, json } from '../../server/http.js';
import { lookUp } from '../../server/lookup.js';
import { cleanQuery } from '../../server/text.js';

export const onRequestPost = handler(async ({ request, env }) => {
  const body = await request.json().catch(() => null);
  const query = cleanQuery(body && body.q);
  if (!query) throw new ApiError(400, 'query_required');
  const db = await database(env);
  return json(await lookUp(env, db, query));
});
