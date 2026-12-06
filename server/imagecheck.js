// Looks at the pictures the writer chose before they go on the site. Gemini picks pictures by
// name and caption without seeing them, so each one is downloaded and shown to Gemini, which
// says whether it's fit for a family-friendly site. Anything that can't be checked is left out.
import { blocked, generate, QUICK, textOf } from './gemini.js';
import { safeImageUrl } from './images.js';

const UA = 'MemeEncyclopedia/1.0 (Cloudflare Pages Functions)';
const TIMEOUT_MS = 8000;
const MAX_BYTES = 5 * 1024 * 1024;
// The picture types Gemini can look at.
const CHECKABLE = /^image\/(jpeg|png|webp)$/i;

const CHECK_PROMPT = `You check pictures before they appear on Meme Encyclopedia, a friendly site that explains internet memes to everyone, including children.

Answer safe: false if the picture shows any of these, even partly, in the background, or as a drawing, cartoon or edit:
- anyone who isn't fully clothed: nudity, partial nudity, see-through clothes, underwear, lingerie, swimwear, bare chests, or sexual or suggestive poses
- weapons of any kind: guns, knives, swords, explosives, or toy or cartoon weapons
- blood, gore, injuries, dead bodies, violence or fighting
- drugs or drug use
- hate symbols, extremist imagery, or slurs or offensive words in any text in the picture
- obscene gestures, or anything sexual, disturbing or shocking

Otherwise answer safe: true. Ordinary meme pictures (faces, animals, cartoons, screenshots, text) are fine. If you aren't sure, answer safe: false. Give a short reason either way.`;

const VERDICT = {
  type: 'OBJECT',
  properties: { safe: { type: 'BOOLEAN' }, reason: { type: 'STRING' } },
  required: ['safe', 'reason'],
};

// Reads at most MAX_BYTES. Returns null if the picture is bigger than that.
async function readLimited(response) {
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

export function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

// Reads Gemini's answer. Only a clear "safe" passes.
export function readVerdict(body) {
  if (blocked(body)) return { safe: false, reason: blocked(body) };
  try {
    const verdict = JSON.parse(textOf(body));
    return { safe: verdict.safe === true, reason: String(verdict.reason || '').slice(0, 300) };
  } catch {
    return { safe: false, reason: 'Gemini’s answer couldn’t be read.' };
  }
}

// { safe, reason } for one picture. Never throws.
export async function checkPicture(env, value) {
  const url = safeImageUrl(value);
  if (!url) return { safe: false, reason: 'Not an https link.' };
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'image/webp,image/png,image/jpeg;q=0.9' },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const type = (response.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
    if (!response.ok || !CHECKABLE.test(type) || !response.body) {
      if (response.body) response.body.cancel().catch(() => {});
      return { safe: false, reason: `Couldn’t check it (HTTP ${response.status}, ${type || 'unknown type'}).` };
    }
    const bytes = await readLimited(response);
    if (!bytes) return { safe: false, reason: 'Too big to check.' };
    const body = await generate(env, {
      systemInstruction: { parts: [{ text: CHECK_PROMPT }] },
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: type, data: toBase64(bytes) } }, { text: 'Check this picture.' }] }],
      generationConfig: { ...QUICK, responseMimeType: 'application/json', responseSchema: VERDICT },
    }, 'Picture check');
    return readVerdict(body);
  } catch (error) {
    return { safe: false, reason: `Couldn’t check it: ${(error && error.message) || error}`.slice(0, 300) };
  }
}

// The cover and top picture that passed. If only one passed, it's used for both.
export async function checkPictures(env, { cover, hero }) {
  const urls = [...new Set([cover && cover.url, hero && hero.url].filter(Boolean))];
  const verdicts = new Map(await Promise.all(urls.map(async (url) => [url, await checkPicture(env, url)])));
  for (const [url, verdict] of verdicts) {
    console.log({ event: 'picture_check', url, ...verdict });
  }
  const passed = (image) => Boolean(image && verdicts.get(image.url) && verdicts.get(image.url).safe);
  let okCover = passed(cover) ? cover : null;
  let okHero = passed(hero) ? hero : null;
  if (!okCover && okHero) {
    const { caption, ...rest } = okHero;
    okCover = rest;
  }
  if (!okHero && okCover) okHero = { ...okCover, caption: '' };
  return { cover: okCover, hero: okHero };
}
