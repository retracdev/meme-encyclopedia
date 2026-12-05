// GET /api/memes/:slug  One full article.
// PUT /api/memes/:slug  Saves the owner's changes (see server/edit.js). Answers { meme }.
import { countView, database, getMeme } from '../../../server/db.js';
import { editMeme } from '../../../server/edit.js';
import { ApiError, handler, json } from '../../../server/http.js';

const MAX_EDIT_BYTES = 400000;

export const onRequestGet = handler(async ({ params, env, waitUntil }) => {
  const slug = String(params.slug || '').slice(0, 100);
  const db = await database(env);
  const meme = await getMeme(db, slug);
  if (!meme) throw new ApiError(404, 'not_found');
  waitUntil(countView(db, slug).catch(() => {}));
  return json({ meme });
});

export const onRequestPut = handler(async ({ params, request, env }) => {
  const slug = String(params.slug || '').slice(0, 100);
  const text = await request.text();
  if (text.length > MAX_EDIT_BYTES) throw new ApiError(413, 'edit_too_large', { source: 'Editor', message: 'The page is too long to save.' });
  let edit;
  try {
    edit = JSON.parse(text);
  } catch {
    throw new ApiError(400, 'invalid_edit', { source: 'Editor', message: 'The changes weren’t valid JSON.' });
  }
  const db = await database(env);
  return json({ meme: await editMeme(db, slug, edit) });
});
