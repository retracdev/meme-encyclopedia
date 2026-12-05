// GET /api/images?q=  Pictures for a search, for the page editor's picture picker.
import { searchImages } from '../../server/images.js';
import { ApiError, handler, json } from '../../server/http.js';
import { cleanQuery } from '../../server/text.js';

export const onRequestGet = handler(async ({ request }) => {
  const query = cleanQuery(new URL(request.url).searchParams.get('q'));
  if (!query) throw new ApiError(400, 'query_required');
  const images = await searchImages(query).catch(() => []);
  return json({
    images: images.map((i) => ({ url: i.url, source: i.source || null, title: i.title || '', width: i.width || null, height: i.height || null })),
  });
});
