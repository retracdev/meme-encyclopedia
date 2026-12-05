// Text helpers shared by search, storage and the article writer.

// A search-friendly key: lowercase letters and numbers separated by single spaces.
// "Distracted Boyfriend!" and "distracted   boyfriend" both become "distracted boyfriend".
export function normalize(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’ʼ']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 120);
}

// The key used for searching. People often type "doge meme" when they mean "doge".
export function searchKey(value) {
  const key = normalize(value);
  const trimmed = key.replace(/^(the )?(.+?) (meme|memes)$/, '$2').trim();
  return trimmed || key;
}

export function slugify(value) {
  return normalize(value).replace(/ /g, '-').slice(0, 80).replace(/-+$/, '') || 'meme';
}

// What someone typed, tidied for display: no control characters, single spaces, capped.
export function cleanQuery(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

// Plain text for an article field. Keeps paragraph breaks, drops markdown emphasis and
// anything that isn't printable, and caps the length.
export function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(^|\s)[*_](\S.*?\S|\S)[*_](?=\s|[.,;:!?]|$)/g, '$1$2')
    .replace(/^#+\s*/gm, '')
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s*\n\s*/g, ' ').replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n')
    .slice(0, max)
    .trim();
}

export function cleanList(value, maxItems, maxLength) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    const text = cleanText(item, maxLength).replace(/\n+/g, ' ');
    const key = normalize(text);
    if (!text || !key || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function escapeLike(value) {
  return value.replace(/[\\%_]/g, (c) => '\\' + c);
}
