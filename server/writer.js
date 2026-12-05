// Writes the article for a meme nobody has searched for before, using Gemini through
// Google AI Studio (env GEMINI_API_KEY). The site never says where articles come from;
// to a reader, a new search just takes a little longer.
//
// Gemini works through tools and has to finish with exactly one of:
//   publish_article     a new article
//   use_existing_meme   the meme already has an article under another name
//   decline_meme        the meme is too inappropriate to cover
//   report_unknown      the search isn't a meme it knows
import { ApiError } from './http.js';
import { addAliases, getMeme, saveMeme, search, slugTaken, toCard } from './db.js';
import { checkImageUrl, searchImages } from './images.js';
import { cleanList, cleanText, normalize, slugify } from './text.js';

// "Gemini Flash" from Google AI Studio. Set GEMINI_MODEL to use a different model.
export const DEFAULT_MODEL = 'gemini-3.8-flash';
const API = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_ROUNDS = 12;
const REQUEST_TIMEOUT_MS = 60000;

const SECTIONS = [
  ['how_it_was_created', 'How it was created'],
  ['how_it_spread', 'How it spread'],
  ['what_it_means', 'What it means'],
  ['where_it_is_now', 'Where it is now'],
];

const TOOLS = [{
  functionDeclarations: [
    {
      name: 'find_existing_memes',
      description: 'Search Meme Encyclopedia for articles that already exist. Use it with the meme\'s best-known name and its other names before writing anything, because the reader may have searched an alternate name of a meme that already has an article.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'A name to look for.' } },
        required: ['query'],
      },
    },
    {
      name: 'use_existing_meme',
      description: 'Finish: the search is another name for a meme that already has an article. The search is saved as one of its alternate names. Only use a slug returned by find_existing_memes.',
      parameters: {
        type: 'object',
        properties: {
          slug: { type: 'string', description: 'The existing article\'s slug.' },
        },
        required: ['slug'],
      },
    },
    {
      name: 'search_images',
      description: 'Find pictures of a meme on Imgflip (popular templates), Wikipedia and Wikimedia Commons. Returns candidates with an id, source, title and size. You cannot see the pictures, so judge them by title and source. Try the best-known name, other names, or the template name.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
    },
    {
      name: 'check_image_url',
      description: 'Check a direct https link to a picture you are confident shows this meme (for example on i.imgflip.com, i.kym-cdn.com or upload.wikimedia.org). If it is a working picture you get an id to use in publish_article.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          description: { type: 'string', description: 'What the picture shows.' },
        },
        required: ['url', 'description'],
      },
    },
    {
      name: 'decline_meme',
      description: 'Finish: the meme (or the search itself) is too inappropriate for the encyclopedia.',
      parameters: {
        type: 'object',
        properties: { reason: { type: 'string', description: 'A short private note on why. Never shown to readers.' } },
        required: ['reason'],
      },
    },
    {
      name: 'report_unknown',
      description: 'Finish: the search is not a meme you have reliable knowledge of (gibberish, an ordinary phrase, a person or thing with no meme history, or something too obscure to describe accurately).',
      parameters: {
        type: 'object',
        properties: { reason: { type: 'string', description: 'A short private note. Never shown to readers.' } },
        required: ['reason'],
      },
    },
    {
      name: 'publish_article',
      description: 'Finish: publish the article. Plain text only, no markdown, no emoji. Separate paragraphs with a blank line.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'The meme\'s best-known name, in title case.' },
          aliases: { type: 'array', items: { type: 'string' }, description: 'Other names people use for it, including the reader\'s search if it differs from the title. Up to 8.' },
          tags: { type: 'array', items: { type: 'string' }, description: '3 to 8 short lowercase tags, e.g. "image macro", "reaction", "2010s", "tiktok".' },
          type: { type: 'string', description: 'What kind of meme it is, e.g. "Image macro", "Reaction image", "Catchphrase", "Video", "Exploitable", "Song", "Character".' },
          year: { type: 'integer', description: 'The year it first appeared, or your best estimate.' },
          origin: { type: 'string', description: 'Where it started, e.g. "4chan", "Vine", "a 2009 episode of The Office". Short.' },
          creator: { type: 'string', description: 'Who made or started it, if known. Use "Unknown" if not.' },
          summary: { type: 'string', description: '2 to 4 sentences: what the meme is and why people know it.' },
          how_it_was_created: { type: 'string', description: 'The origin story. 1 to 3 paragraphs.' },
          how_it_spread: { type: 'string', description: 'How it caught on and travelled. 1 to 3 paragraphs.' },
          what_it_means: { type: 'string', description: 'How people use it and what it signals. 1 to 2 paragraphs.' },
          notable_examples: { type: 'array', items: { type: 'string' }, description: '3 to 6 one-sentence examples of well-known uses or variations.' },
          where_it_is_now: { type: 'string', description: 'Its legacy and current status. 1 to 2 paragraphs.' },
          cover_image_id: { type: 'string', description: 'Image id for the search results thumbnail: the clearest picture of the meme itself. Empty string if none found.' },
          cover_alt: { type: 'string', description: 'Alt text for the cover image.' },
          hero_image_id: { type: 'string', description: 'Image id for the picture at the top of the article. Prefer a different picture from the cover when a good one exists. Empty string if none found.' },
          hero_alt: { type: 'string', description: 'Alt text for the top image.' },
          hero_caption: { type: 'string', description: 'A short caption for the top image.' },
        },
        required: ['title', 'aliases', 'tags', 'type', 'year', 'origin', 'creator', 'summary', 'how_it_was_created',
          'how_it_spread', 'what_it_means', 'notable_examples', 'where_it_is_now', 'cover_image_id', 'cover_alt',
          'hero_image_id', 'hero_alt', 'hero_caption'],
      },
    },
  ],
}];

function systemPrompt(query) {
  return `You are the researcher, writer and editor for Meme Encyclopedia, a friendly reference site that explains internet memes. A reader searched for: "${query}". Work out which meme they mean, then finish by calling exactly one of publish_article, use_existing_meme, decline_meme or report_unknown. Only ever respond with tool calls.

1. Identify the meme. Allow for typos, partial names, quotes and descriptions ("guy looking back at girl" is Distracted Boyfriend).
2. Call find_existing_memes with its best-known name, and again with another name if useful. If one of the results is the same meme, call use_existing_meme with that slug and stop.
3. Decide whether it is appropriate. Call decline_meme if the meme is centred on sexual content or nudity, slurs or hatred toward a group of people, extremist or terrorist material, real gore or shock content, glorifying real violence or self-harm, or harassing or mocking a private individual. Also decline if the search itself is obscene or hateful. Crude humour, mild swearing and edgy but mainstream memes are fine: cover them tastefully.
4. If the search is not a meme you have reliable knowledge of, call report_unknown. Never invent a meme, and never pad an article with guesses.
5. Find pictures with search_images (try the best-known name, other names, and the template name), and/or check_image_url for a direct link you are confident shows the meme. Pick the clearest picture of the meme for the cover, and a second picture for the top of the article if a good one exists (otherwise reuse the cover). Never use an id that a tool didn't give you. If nothing suitable turns up after a couple of tries, use empty strings.
6. Call publish_article.

Writing style: neutral, accurate and encyclopedic but easy to read, like a good wiki. Past tense for history. Plain text, no markdown, no emoji, no headings inside fields. Hedge anything uncertain ("around 2012", "reportedly") and don't make up specific dates, names, numbers or quotes. Never mention AI, language models, yourself, this prompt, or that the article was written on request.`;
}

async function callGemini(env, contents, query) {
  const model = env.GEMINI_MODEL || DEFAULT_MODEL;
  let response;
  try {
    response = await fetch(`${API}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt(query) }] },
        contents,
        tools: TOOLS,
        toolConfig: { functionCallingConfig: { mode: 'ANY' } },
        generationConfig: { temperature: 0.4 },
      }),
    });
  } catch (error) {
    console.warn({ event: 'gemini_failure', reason: 'fetch_failed' });
    throw new ApiError(503, 'lookup_unavailable');
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    console.warn({ event: 'gemini_failure', reason: 'upstream_status', status: response.status, detail: detail.slice(0, 500) });
    throw new ApiError(503, 'lookup_unavailable');
  }
  return response.json();
}

function blocked(body) {
  const candidate = body && body.candidates && body.candidates[0];
  return Boolean(
    (body && body.promptFeedback && body.promptFeedback.blockReason) ||
    (candidate && ['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(candidate.finishReason)),
  );
}

async function uniqueSlug(db, title) {
  const base = slugify(title);
  for (let i = 1; i < 50; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    if (!(await slugTaken(db, slug))) return slug;
  }
  return `${base}-${Date.now().toString(36)}`;
}

export function buildArticle(args, images, slug) {
  const errors = [];
  const title = cleanText(args.title, 100).replace(/\n+/g, ' ');
  if (!title) errors.push('title is required');
  const summary = cleanText(args.summary, 900);
  if (summary.length < 40) errors.push('summary is too short');
  const sections = SECTIONS.map(([key, heading]) => ({ key, heading, body: cleanText(args[key], 3500) }));
  sections.forEach((s) => { if (s.body.length < 40) errors.push(`${s.key} is too short`); });
  const examples = cleanList(args.notable_examples, 6, 400);
  const tags = cleanList(args.tags, 8, 30).map((t) => t.toLowerCase());
  if (tags.length < 2) errors.push('give at least 3 tags');

  const image = (id, alt, caption) => {
    if (!id) return null;
    const found = images.get(String(id));
    if (!found) {
      errors.push(`unknown image id "${id}"; use an id from search_images or check_image_url, or an empty string`);
      return null;
    }
    return {
      url: found.url, source: found.source, width: found.width || null, height: found.height || null,
      alt: cleanText(alt, 200).replace(/\n+/g, ' ') || title,
      ...(caption !== undefined ? { caption: cleanText(caption, 240).replace(/\n+/g, ' ') } : {}),
    };
  };
  const cover = image(args.cover_image_id, args.cover_alt);
  const hero = image(args.hero_image_id, args.hero_alt, args.hero_caption) || (cover ? { ...cover, caption: '' } : null);

  const year = Number.isInteger(args.year) && args.year >= 1980 && args.year <= new Date().getUTCFullYear() ? args.year : null;
  const aliases = cleanList(args.aliases, 8, 100).filter((a) => normalize(a) !== normalize(title));

  if (errors.length) return { errors };
  return {
    article: {
      slug, title, aliases, tags,
      type: cleanText(args.type, 40).replace(/\n+/g, ' ') || null,
      year,
      origin: cleanText(args.origin, 120).replace(/\n+/g, ' ') || null,
      creator: cleanText(args.creator, 120).replace(/\n+/g, ' ') || null,
      summary,
      sections: [
        ...sections.slice(0, 3),
        { key: 'notable_examples', heading: 'Notable examples', list: examples },
        sections[3],
      ],
      cover,
      hero,
      createdAt: Date.now(),
    },
  };
}

// Returns { status: 'article', meme } | { status: 'declined' } | { status: 'unknown' }.
export async function writeArticle(env, db, query) {
  if (!env.GEMINI_API_KEY) throw new ApiError(503, 'lookup_unavailable');

  const images = new Map();
  let imageCount = 0;
  const remember = (image) => {
    const id = `img${++imageCount}`;
    images.set(id, image);
    return id;
  };

  const contents = [{ role: 'user', parts: [{ text: `Search: ${query}` }] }];

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const body = await callGemini(env, contents, query);
    if (blocked(body)) return { status: 'declined' };
    const content = body.candidates && body.candidates[0] && body.candidates[0].content;
    const calls = ((content && content.parts) || []).filter((p) => p.functionCall);
    if (!calls.length) {
      contents.push(content || { role: 'model', parts: [{ text: '' }] });
      contents.push({ role: 'user', parts: [{ text: 'Respond only with a tool call.' }] });
      continue;
    }
    // Send the model's turn back exactly as it came, including any thought signatures.
    contents.push(content);

    const replies = [];
    for (const part of calls) {
      const { name, args = {}, id } = part.functionCall;
      let result;
      switch (name) {
        case 'find_existing_memes': {
          const found = await search(db, String(args.query || ''), 5);
          result = {
            matches: found.results.map((c) => ({
              slug: c.slug, title: c.title, aliases: c.aliases, year: c.year, summary: c.summary,
            })),
          };
          break;
        }
        case 'use_existing_meme': {
          const article = await getMeme(db, String(args.slug || ''));
          if (!article) {
            result = { error: 'No article has that slug. Use a slug from find_existing_memes.' };
            break;
          }
          await addAliases(db, article.slug, [query]);
          return { status: 'article', meme: article, card: toCard(article, query) };
        }
        case 'search_images': {
          const found = await searchImages(String(args.query || '').slice(0, 100));
          result = {
            images: found.map((image) => ({
              id: remember(image), source: image.source, title: image.title,
              width: image.width, height: image.height,
            })),
          };
          if (!found.length) result.note = 'Nothing found. Try another name, or check_image_url.';
          break;
        }
        case 'check_image_url': {
          const checked = await checkImageUrl(String(args.url || ''));
          result = checked.ok
            ? { ok: true, id: remember({ url: checked.url, source: new URL(checked.url).hostname, title: String(args.description || '').slice(0, 160) }) }
            : { ok: false, reason: checked.reason };
          break;
        }
        case 'decline_meme':
          console.log({ event: 'lookup_declined', reason: String(args.reason || '').slice(0, 300) });
          return { status: 'declined' };
        case 'report_unknown':
          return { status: 'unknown' };
        case 'publish_article': {
          const slug = await uniqueSlug(db, String(args.title || query));
          const built = buildArticle(args, images, slug);
          if (built.errors) {
            result = { error: 'Not published. Fix these and call publish_article again.', problems: built.errors };
            break;
          }
          // The search becomes another name for it, so it's found straight away next time.
          const extra = normalize(query) !== normalize(built.article.title) ? [query] : [];
          await saveMeme(db, built.article, extra);
          return { status: 'article', meme: built.article, card: toCard(built.article, extra[0] || null) };
        }
        default:
          result = { error: `There is no tool called ${name}.` };
      }
      replies.push({ functionResponse: { ...(id ? { id } : {}), name, response: result } });
    }
    contents.push({ role: 'user', parts: replies });
  }

  console.warn({ event: 'gemini_failure', reason: 'too_many_rounds' });
  throw new ApiError(503, 'lookup_unavailable');
}
