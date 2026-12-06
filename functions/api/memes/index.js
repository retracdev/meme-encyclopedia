// GET /api/memes             The newest articles, for the home page.
// GET /api/memes?all&offset=N  Every article, A to Z, a page at a time (the "All" page).
import { allMemes, count, database, recent } from '../../../server/db.js';
import { handler, json } from '../../../server/http.js';

export const onRequestGet = handler(async ({ env, request }) => {
  const db = await database(env);
  const params = new URL(request.url).searchParams;
  if (params.has('all')) {
    const offset = Math.max(0, Math.min(Number.parseInt(params.get('offset'), 10) || 0, 1e6));
    const [page, total] = await Promise.all([allMemes(db, offset), count(db)]);
    return json({ ...page, total });
  }
  const [memes, total] = await Promise.all([recent(db, 12), count(db)]);
  return json({ memes, total });
});
