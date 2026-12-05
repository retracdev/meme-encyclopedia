// GET /api/memes/:slug  One full article.
import { countView, database, getMeme } from '../../../server/db.js';
import { ApiError, handler, json } from '../../../server/http.js';

export const onRequestGet = handler(async ({ params, env, waitUntil }) => {
  const slug = String(params.slug || '').slice(0, 100);
  const db = await database(env);
  const meme = await getMeme(db, slug);
  if (!meme) throw new ApiError(404, 'not_found');
  waitUntil(countView(db, slug).catch(() => {}));
  return json({ meme });
});
