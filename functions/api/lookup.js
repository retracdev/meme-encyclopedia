// POST /api/lookup { q }  Looks further into a search that has no page yet.
// Answers with a stream of server-sent events, one JSON object each (see server/writer.js),
// so a new page can be shown while it's still being written. Ends with an error event
// ({ type: 'error', code }) if something goes wrong.
import { database } from '../../server/db.js';
import { ApiError, handler } from '../../server/http.js';
import { lookUp } from '../../server/lookup.js';
import { cleanQuery } from '../../server/text.js';

export const onRequestPost = handler(async ({ request, env, waitUntil }) => {
  const body = await request.json().catch(() => null);
  const query = cleanQuery(body && body.q);
  if (!query) throw new ApiError(400, 'query_required');
  const db = await database(env);

  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  let open = true;
  const send = (event) => {
    if (!open) return;
    writer.write(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)).catch(() => { open = false; });
  };

  // Keeps going if the reader leaves, so the page still gets finished and saved.
  const work = lookUp(env, db, query, send)
    .catch((error) => {
      if (!(error instanceof ApiError)) console.error({ event: 'lookup_failed', message: error && error.message });
      send({ type: 'error', code: error instanceof ApiError ? error.code : 'server_error' });
    })
    .finally(() => writer.close().catch(() => {}));
  waitUntil(work);

  return new Response(readable, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});
