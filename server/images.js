// Finding pictures for articles. The writer can't see images, so it searches these sources
// by name and picks from what comes back, or checks a direct link it already knows.
import { normalize } from './text.js';

const UA = 'MemeEncyclopedia/1.0 (Cloudflare Pages Functions)';
const TIMEOUT_MS = 6000;
const IMGFLIP_CACHE_MS = 6 * 60 * 60 * 1000;
const RASTER = /^image\/(jpeg|png|gif|webp|avif)$/i;

let imgflipCache = null;

async function getJson(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function words(value) {
  return normalize(value).split(' ').filter((w) => w.length > 1);
}

// How well a template name matches the search, 0 to 1.
function overlap(query, name) {
  const q = words(query);
  const n = new Set(words(name));
  if (!q.length || !n.size) return 0;
  return q.filter((w) => n.has(w)).length / Math.max(q.length, n.size);
}

// Imgflip's list of the most popular meme templates. No key needed.
async function imgflip(query) {
  if (!imgflipCache || imgflipCache.at < Date.now() - IMGFLIP_CACHE_MS) {
    const body = await getJson('https://api.imgflip.com/get_memes');
    imgflipCache = { at: Date.now(), memes: (body && body.data && body.data.memes) || [] };
  }
  return imgflipCache.memes
    .map((m) => ({ m, score: overlap(query, m.name) }))
    .filter((x) => x.score >= 0.34)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ m }) => ({
      url: m.url, width: m.width, height: m.height,
      source: 'Imgflip', title: `${m.name} (blank template)`,
    }));
}

// Lead images of matching Wikipedia articles.
async function wikipedia(query) {
  const params = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', generator: 'search',
    gsrsearch: query, gsrlimit: '4', prop: 'pageimages', piprop: 'thumbnail', pithumbsize: '1200',
  });
  const body = await getJson(`https://en.wikipedia.org/w/api.php?${params}`);
  const pages = (body && body.query && body.query.pages) || [];
  return pages
    .filter((p) => p.thumbnail && p.thumbnail.source)
    .sort((a, b) => a.index - b.index)
    .map((p) => ({
      url: p.thumbnail.source, width: p.thumbnail.width, height: p.thumbnail.height,
      source: 'Wikipedia', title: `Lead image of the Wikipedia article "${p.title}"`,
    }));
}

// Files on Wikimedia Commons.
async function commons(query) {
  const params = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', generator: 'search',
    gsrsearch: `${query} filetype:bitmap`, gsrnamespace: '6', gsrlimit: '6',
    prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '1200',
  });
  const body = await getJson(`https://commons.wikimedia.org/w/api.php?${params}`);
  const pages = (body && body.query && body.query.pages) || [];
  return pages
    .filter((p) => p.imageinfo && p.imageinfo[0] && RASTER.test(p.imageinfo[0].mime || ''))
    .sort((a, b) => a.index - b.index)
    .map((p) => {
      const info = p.imageinfo[0];
      const meta = info.extmetadata || {};
      const description = meta.ImageDescription && meta.ImageDescription.value
        ? String(meta.ImageDescription.value).replace(/<[^>]*>/g, '').slice(0, 160) : '';
      return {
        url: info.thumburl || info.url,
        width: info.thumbwidth || info.width,
        height: info.thumbheight || info.height,
        source: 'Wikimedia Commons',
        title: `${p.title.replace(/^File:/, '')}${description ? ` — ${description}` : ''}`,
      };
    });
}

export async function searchImages(query) {
  const settled = await Promise.allSettled([imgflip(query), wikipedia(query), commons(query)]);
  const seen = new Set();
  const images = [];
  for (const result of settled) {
    if (result.status !== 'fulfilled') continue;
    for (const image of result.value) {
      if (!safeImageUrl(image.url) || seen.has(image.url)) continue;
      seen.add(image.url);
      images.push(image);
    }
  }
  return images.slice(0, 10);
}

export function safeImageUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const host = url.hostname;
    // No bare IP addresses or local names.
    if (!host.includes('.') || /^[\d.]+$/.test(host) || host.startsWith('[') || /\.(local|internal|localhost)$/.test(host)) return null;
    return url.href.length <= 2000 ? url.href : null;
  } catch {
    return null;
  }
}

// Checks that a link really is a picture, without downloading all of it.
export async function checkImageUrl(value) {
  const url = safeImageUrl(value);
  if (!url) return { ok: false, reason: 'Only full https links are allowed.' };
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9' },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const type = (response.headers.get('Content-Type') || '').split(';')[0].trim();
    if (response.body) response.body.cancel().catch(() => {});
    if (!response.ok) return { ok: false, reason: `The link answered with HTTP ${response.status}.` };
    if (!RASTER.test(type)) return { ok: false, reason: `The link is not a picture (${type || 'unknown type'}).` };
    return { ok: true, url: safeImageUrl(response.url) || url };
  } catch {
    return { ok: false, reason: 'The link could not be reached.' };
  }
}
