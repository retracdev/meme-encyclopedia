// GET /api/memes  The newest articles, for the home page.
import { count, database, recent } from '../../../server/db.js';
import { handler, json } from '../../../server/http.js';

export const onRequestGet = handler(async ({ env }) => {
  const db = await database(env);
  const [memes, total] = await Promise.all([recent(db, 12), count(db)]);
  return json({ memes, total });
});
