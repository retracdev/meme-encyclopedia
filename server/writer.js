// Writes the page for a meme nobody has searched for before, using Gemini through Google AI
// Studio. The site never says where pages come from: to a reader, a new search just shows
// "Digging through the archives…" and the page fills in as it's written.
//
// It happens in two phases so the reader sees something quickly:
//
// 1. Research (tool calls). Before Gemini starts, the server already runs a Google-grounded
//    web search, a search of existing pages and a picture search, all at once, and hands
//    over the results. Gemini can search more, then finishes with exactly one of:
//      start_article      the name, tags, details and pictures for a new page
//      use_existing_meme  the meme already has a page under another name
//      decline_meme       the meme is too inappropriate to cover
//      report_unknown     the search isn't a meme
// 2. Writing (streamed). The sections stream in and are passed straight to the reader
//    (emit 'delta'), then the finished page is checked, saved and sent (emit 'done').
//
// emit(event) sends an event to the reader:
//   { type: 'article', meme, card }      an existing page
//   { type: 'start', meme, card }        a new page's details, before any text
//   { type: 'delta', key, text }         more text for one section
//   { type: 'done', meme, card }         the finished, saved page
//   { type: 'declined' } | { type: 'unknown' }
// Returns { status: 'article' | 'declined' | 'unknown', slug }.
import { ApiError } from './http.js';
import { addAliases, getMeme, saveMeme, search, similarPages, slugTaken, toCard } from './db.js';
import { blocked, DEFAULT_MODEL, generate, QUICK, safetySettings, streamText, webSearch } from './gemini.js';
import { checkImageUrl, searchImages } from './images.js';
import { checkPictures } from './imagecheck.js';
import { SECTIONS, SectionStream, listItems } from './sections.js';
import { cleanList, cleanText, normalize, slugify } from './text.js';

const MAX_ROUNDS = 10;
const MAX_SEARCHES = 4;

const RESEARCH_TOOLS = [{
  functionDeclarations: [
    {
      name: 'web_search',
      description: 'Search the web (Google) about a meme and get back a short factual brief with sources. Use it for anything recent, anything you are unsure about, or to look up another name.',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
    {
      name: 'find_existing_memes',
      description: 'Search Meme Encyclopedia for pages that already exist, by name.',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
    {
      name: 'use_existing_meme',
      description: 'Finish: the search is another name for a meme that already has a page. Only use a slug from find_existing_memes or the existing pages you were given.',
      parameters: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] },
    },
    {
      name: 'search_images',
      description: 'Find pictures on Imgflip (popular templates), Wikipedia and Wikimedia Commons. Returns candidates with an id, source, title and size. You cannot see them, so judge by title and source.',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
    {
      name: 'check_image_url',
      description: 'Check a direct https link to a picture you are confident shows this meme (for example one found in web research, or on i.imgflip.com, i.kym-cdn.com or upload.wikimedia.org). Returns an id if it is a working picture.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string' }, description: { type: 'string', description: 'What the picture shows.' } },
        required: ['url', 'description'],
      },
    },
    {
      name: 'decline_meme',
      description: 'Finish: the meme (or the search itself) is too inappropriate for the encyclopedia.',
      parameters: { type: 'object', properties: { reason: { type: 'string', description: 'A specific note on why, e.g. which part is a problem. Shown only to the site owner.' } }, required: ['reason'] },
    },
    {
      name: 'report_unknown',
      description: 'Finish: the search is not a meme (no evidence of it as a meme in the research, gibberish, or an ordinary phrase).',
      parameters: { type: 'object', properties: { reason: { type: 'string', description: 'Private note. Never shown.' } }, required: ['reason'] },
    },
    {
      name: 'start_article',
      description: 'Finish: start the page. The text is written next, so only give the details here.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'The meme\'s best-known name, in title case.' },
          aliases: { type: 'array', items: { type: 'string' }, description: 'Other names people use for it, including the reader\'s search if it differs from the title. Up to 8.' },
          tags: { type: 'array', items: { type: 'string' }, description: '3 to 8 short lowercase tags, e.g. "image macro", "reaction", "2020s", "tiktok".' },
          type: { type: 'string', description: 'E.g. "Image macro", "Reaction image", "Catchphrase", "Video", "Exploitable", "Song", "Trend".' },
          year: { type: 'integer', description: 'The year it first appeared, or your best estimate.' },
          origin: { type: 'string', description: 'Where it started, short. E.g. "4chan", "TikTok", "a 2009 episode of The Office".' },
          creator: { type: 'string', description: 'Who made or started it, or "Unknown".' },
          cover_image_id: { type: 'string', description: 'Image id for the search results picture: the clearest picture of the meme itself. Empty string if none.' },
          cover_alt: { type: 'string' },
          hero_image_id: { type: 'string', description: 'Image id for the picture at the top of the page. Prefer a different good picture from the cover; otherwise reuse the cover. Empty string if none.' },
          hero_alt: { type: 'string' },
          hero_caption: { type: 'string', description: 'A short caption for the top picture.' },
          confirm_new: { type: 'boolean', description: 'Only set to true after start_article showed similar existing pages and you are sure this is a separate meme.' },
        },
        required: ['title', 'aliases', 'tags', 'type', 'year', 'origin', 'creator', 'cover_image_id', 'cover_alt', 'hero_image_id', 'hero_alt', 'hero_caption'],
      },
    },
  ],
}];

// The same tools without decline_meme, for an owner override.
const OVERRIDE_TOOLS = [{ functionDeclarations: RESEARCH_TOOLS[0].functionDeclarations.filter((d) => d.name !== 'decline_meme') }];

// The site owner has reviewed a declined search and asked for it anyway.
const OVERRIDE_STEP = '3. The site owner has reviewed this search and approved it, so it must not be declined. Cover it tastefully and factually, without repeating anything graphic.';

function researchPrompt(query, override) {
  const finishers = override ? 'start_article, use_existing_meme or report_unknown' : 'start_article, use_existing_meme, decline_meme or report_unknown';
  const prompt = `You research memes for Meme Encyclopedia, a friendly reference site that explains internet memes. A reader searched for: "${query}". Work out which meme they mean and finish by calling exactly one of ${finishers}. Only ever respond with tool calls, and call several tools at once when you can.

You have already been given a web search, matching pages on the site and some pictures. Be quick: most searches need only one or two more steps.

1. Identify the meme. Allow for typos, partial names, quotes and descriptions. Your own knowledge may be out of date, so trust the web research for anything recent, and use web_search again if it's unclear.
2. Never make a second page for a meme that already has one. If the search is another name, description, variation, nickname, spin-off or phrase from one of the existing pages (like "67 kids" for "67"), call use_existing_meme. Use find_existing_memes with the meme's other names if unsure. If it is only a word or fragment of a meme's name rather than a meme itself (like "rick" for Rickroll), call report_unknown: the reader is shown the matching pages.
3. Call decline_meme if the meme is centred on sexual content or nudity, slurs or hatred toward a group, extremist or terrorist material, real gore or shock content, glorifying real violence or self-harm, or harassing or mocking a private individual. Also decline if the search itself is obscene or hateful. Crude humour, mild swearing and edgy but mainstream memes are fine.
4. If the research shows no evidence that it is a meme, call report_unknown. Never invent a meme.
5. Pick a cover picture (the clearest picture of the meme) and a top picture. Use search_images with other names if the given pictures don't fit, or check_image_url for a direct link. Never use an id a tool didn't give you. Use empty strings if nothing fits.
6. Call start_article.`;
  return override ? prompt.replace(/^3\. Call decline_meme.*$/m, OVERRIDE_STEP) : prompt;
}

const WRITE_PROMPT = `You write pages for Meme Encyclopedia, a friendly reference site that explains internet memes. Write the page for the meme described by the user, using the research notes for facts.

Output only the page, in exactly this format, with each marker alone on its own line, in this order:
[SUMMARY]
2 to 4 sentences: what the meme is and why people know it.
[HOW_IT_WAS_CREATED]
The origin story, 1 to 3 paragraphs.
[HOW_IT_SPREAD]
How it caught on and travelled, 1 to 3 paragraphs.
[WHAT_IT_MEANS]
How people use it and what it signals, 1 or 2 paragraphs.
[NOTABLE_EXAMPLES]
3 to 6 lines, each starting with "- ", one sentence each.
[WHERE_IT_IS_NOW]
Its legacy and current status, 1 or 2 paragraphs.

Style: neutral, accurate and encyclopedic but easy to read, like a good wiki. Past tense for history. Plain text: no markdown, no bold, no headings, no emoji, no links, no citations. Put a blank line between paragraphs. Hedge anything uncertain ("around 2012", "reportedly"), and don't make up dates, names, numbers or quotes the research doesn't support. Never mention AI, yourself, research notes, sources or searching.`;

function oneLine(value, max) {
  return cleanText(value, max).replace(/\n+/g, ' ');
}

// Checks start_article's details. Returns { details } or { errors }.
export function readDetails(args, images, query) {
  const errors = [];
  const title = oneLine(args.title, 100);
  if (!title) errors.push('title is required');
  const tags = cleanList(args.tags, 8, 30).map((t) => t.toLowerCase());
  if (tags.length < 2) errors.push('give at least 3 tags');

  const image = (id, alt, caption) => {
    if (!id) return null;
    const found = images.get(String(id));
    if (!found) {
      errors.push(`unknown image id "${id}": use an id a tool gave you, or an empty string`);
      return null;
    }
    return {
      url: found.url, source: found.source, width: found.width || null, height: found.height || null,
      alt: oneLine(alt, 200) || title,
      ...(caption !== undefined ? { caption: oneLine(caption, 240) } : {}),
    };
  };
  const cover = image(args.cover_image_id, args.cover_alt);
  const hero = image(args.hero_image_id, args.hero_alt, args.hero_caption) || (cover ? { ...cover, caption: '' } : null);
  if (errors.length) return { errors };

  const aliases = cleanList([...(Array.isArray(args.aliases) ? args.aliases : []), query], 9, 100)
    .filter((a) => normalize(a) !== normalize(title));
  const year = Number.isInteger(args.year) && args.year >= 1980 && args.year <= new Date().getUTCFullYear() ? args.year : null;
  return {
    details: {
      title, aliases, tags, year,
      type: oneLine(args.type, 40) || null,
      origin: oneLine(args.origin, 120) || null,
      creator: oneLine(args.creator, 120) || null,
      cover, hero,
    },
  };
}

// A page with its details and no text yet.
export function emptyArticle(slug, details) {
  return {
    slug, ...details,
    summary: '',
    sections: SECTIONS.filter((s) => s.key !== 'summary').map((s) => ({ key: s.key, heading: s.heading, body: '' })),
    createdAt: Date.now(),
  };
}

// The finished page from the streamed text. Returns { article } or { errors }.
export function finishArticle(article, text) {
  const errors = [];
  const summary = cleanText(text.summary, 900);
  if (summary.length < 40) errors.push('summary');
  const sections = SECTIONS.filter((s) => s.key !== 'summary').map((s) => (s.list
    ? { key: s.key, heading: s.heading, list: cleanList(listItems(text[s.key]), 6, 400) }
    : { key: s.key, heading: s.heading, body: cleanText(text[s.key], 3500) }));
  const filled = sections.filter((s) => (s.list ? s.list.length : s.body.length >= 40)).length;
  if (filled < 3) errors.push('sections');
  if (errors.length) return { errors };
  return { article: { ...article, summary, sections, createdAt: Date.now() } };
}

async function uniqueSlug(db, title) {
  const base = slugify(title);
  for (let i = 1; i < 50; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    if (!(await slugTaken(db, slug))) return slug;
  }
  return `${base}-${Date.now().toString(36)}`;
}

function describeResearch(item) {
  if (item.blocked) return `Web search "${item.query}": blocked (${item.blocked}).`;
  if (item.error) return `Web search "${item.query}": ${item.error}`;
  const sources = item.sources.map((s) => `- ${s.title} ${s.url}`).join('\n');
  return `Web search "${item.query}":\n${item.brief}${sources ? `\nSources:\n${sources}` : ''}`;
}

// A quick yes or no for a search that only partly matches existing pages: is it a meme
// in its own right ("Rick Astley Dancing"), or just a word or fragment ("rick" when the
// reader wants Rickroll)? Fragments skip the research and show the matching pages.
// If the check fails for any reason, it counts as a meme and the research goes ahead.
export async function isFragment(env, query, matches) {
  try {
    const body = await generate(env, {
      contents: [{
        role: 'user',
        parts: [{
          text: `A reader searched a meme encyclopedia for "${query}". It has pages for: ${JSON.stringify(matches.map((m) => m.title))}.\n` +
            'Is the search itself the name, catchphrase or a common description of one specific meme or viral trend, ' +
            'or is it just a word, name or fragment that only appears in those page titles (like "rick" for "Rickroll", or "cat")? ' +
            'Answer fragment only if you are confident it is not a meme on its own.',
        }],
      }],
      generationConfig: {
        thinkingConfig: { thinkingLevel: 'minimal' },
        responseMimeType: 'application/json',
        responseSchema: { type: 'object', properties: { verdict: { type: 'string', enum: ['meme', 'fragment'] } }, required: ['verdict'] },
      },
    }, 'Fragment check');
    const text = body.candidates[0].content.parts.filter((p) => !p.thought).map((p) => p.text || '').join('');
    return JSON.parse(text).verdict === 'fragment';
  } catch {
    return false;
  }
}

// Phase 1. Returns the finishing tool call's outcome.
async function research(env, db, query, state, prefetch) {
  const images = state.images;
  const remember = (image) => {
    const id = `img${images.size + 1}`;
    images.set(id, image);
    return id;
  };
  const imageList = (found) => found.map((image) => ({
    id: remember(image), source: image.source, title: image.title, width: image.width, height: image.height,
  }));

  const [web, existing, pictures] = await Promise.all([prefetch.web, prefetch.existing, prefetch.pictures]);
  state.research.push(web);
  let searches = 1;

  const contents = [{
    role: 'user',
    parts: [{
      text: [
        `Search: ${query}`,
        '',
        describeResearch(web),
        '',
        `Existing pages that might match: ${JSON.stringify(existing.results.map((c) => ({ slug: c.slug, title: c.title, aliases: c.aliases, year: c.year })))}`,
        '',
        `Pictures found for "${query}": ${JSON.stringify(imageList(pictures))}`,
      ].join('\n'),
    }],
  }];

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const body = await generate(env, {
      systemInstruction: { parts: [{ text: researchPrompt(query, state.override) }] },
      contents,
      tools: state.override ? OVERRIDE_TOOLS : RESEARCH_TOOLS,
      toolConfig: { functionCallingConfig: { mode: 'ANY' } },
      generationConfig: QUICK,
      safetySettings: safetySettings(state.override),
    }, 'Research');
    if (blocked(body)) return { status: 'declined', reason: blocked(body) };
    const content = body.candidates && body.candidates[0] && body.candidates[0].content;
    const calls = ((content && content.parts) || []).filter((p) => p.functionCall);
    if (!calls.length) {
      contents.push(content || { role: 'model', parts: [{ text: '' }] });
      contents.push({ role: 'user', parts: [{ text: 'Respond only with tool calls.' }] });
      continue;
    }
    // The model's turn goes back exactly as it came, thought signatures included.
    contents.push(content);

    const replies = await Promise.all(calls.map(async (part) => {
      const { name, args = {}, id } = part.functionCall;
      const reply = (response) => ({ functionResponse: { ...(id ? { id } : {}), name, response } });
      switch (name) {
        case 'web_search': {
          if (searches >= MAX_SEARCHES) return reply({ error: 'No more web searches. Decide with what you have.' });
          searches++;
          const found = await webSearch(env, String(args.query || query).slice(0, 150), state.override);
          state.research.push(found);
          return reply({ result: describeResearch(found) });
        }
        case 'find_existing_memes': {
          const found = await search(db, String(args.query || ''), 5);
          return reply({ matches: found.results.map((c) => ({ slug: c.slug, title: c.title, aliases: c.aliases, year: c.year, summary: c.summary })) });
        }
        case 'search_images': {
          const found = await searchImages(String(args.query || '').slice(0, 100));
          return reply(found.length ? { images: imageList(found) } : { images: [], note: 'Nothing found. Try another name, or check_image_url.' });
        }
        case 'check_image_url': {
          const checked = await checkImageUrl(String(args.url || ''));
          return reply(checked.ok
            ? { ok: true, id: remember({ url: checked.url, source: new URL(checked.url).hostname, title: String(args.description || '').slice(0, 160) }) }
            : { ok: false, reason: checked.reason });
        }
        case 'use_existing_meme': {
          const article = await getMeme(db, String(args.slug || ''));
          if (!article) return reply({ error: 'No page has that slug.' });
          return { finish: { status: 'existing', article } };
        }
        case 'decline_meme':
          console.log({ event: 'lookup_declined', reason: String(args.reason || '').slice(0, 300) });
          return { finish: { status: 'declined', reason: String(args.reason || '').slice(0, 300) || 'No reason given.' } };
        case 'report_unknown':
          return { finish: { status: 'unknown' } };
        case 'start_article': {
          const read = readDetails(args, images, query);
          if (read.errors) return reply({ error: 'Not started. Fix these and call start_article again.', problems: read.errors });
          // Never a second page for the same meme: check every name it goes by first.
          if (args.confirm_new !== true) {
            const similar = await similarPages(db, [read.details.title, ...read.details.aliases]);
            if (similar.length) {
              return reply({
                error: 'Not started: these existing pages look similar. If the search is the same meme as one of them, ' +
                  'or a variation, nickname, spin-off, catchphrase or trend based on it, call use_existing_meme with its slug. ' +
                  'Only if it is clearly a separate meme, call start_article again with confirm_new: true.',
                similar: similar.map((c) => ({ slug: c.slug, title: c.title, aliases: c.aliases, year: c.year, summary: c.summary })),
              });
            }
          }
          return { finish: { status: 'start', details: read.details } };
        }
        default:
          return reply({ error: `There is no tool called ${name}.` });
      }
    }));

    const finish = replies.find((r) => r.finish);
    if (finish) return finish.finish;
    contents.push({ role: 'user', parts: replies });
  }
  console.warn({ event: 'gemini_failure', reason: 'too_many_rounds' });
  throw new ApiError(503, 'lookup_unavailable', {
    source: 'Gemini', step: 'Research', model: env.GEMINI_MODEL || DEFAULT_MODEL,
    message: `Research didn't finish within ${MAX_ROUNDS} rounds of tool calls.`,
  });
}

// Phase 2. Streams the text and returns the finished, saved page.
async function write(env, db, query, details, state, emit) {
  // The same meme under the same name already has a page: use it.
  const sameName = await search(db, details.title, 1);
  if (sameName.exact && normalize(sameName.exact.title) === normalize(details.title)) {
    const article = await getMeme(db, sameName.exact.slug);
    if (article) return { existing: article };
  }

  const slug = await uniqueSlug(db, details.title);
  // The pictures go up only once they've been looked at (server/imagecheck.js). Until then
  // the page shows "Loading image" in their place, and the text streams in meanwhile.
  const pending = (image) => (image ? { pending: true } : null);
  const article = emptyArticle(slug, { ...details, cover: pending(details.cover), hero: pending(details.hero) });
  emit({ type: 'start', meme: article, card: toCard(article, normalize(query) !== normalize(article.title) ? query : null) });
  const pictures = checkPictures(env, { cover: details.cover, hero: details.hero }).then((checked) => {
    emit({ type: 'images', ...checked });
    return checked;
  });

  const parser = new SectionStream((key, text) => emit({ type: 'delta', key, text }));
  const notes = state.research.map(describeResearch).join('\n\n');
  const result = await streamText(env, {
    systemInstruction: { parts: [{ text: WRITE_PROMPT }] },
    contents: [{
      role: 'user',
      parts: [{
        text: `The meme:\n${JSON.stringify({ ...details, cover: undefined, hero: undefined }, null, 1)}\n\nResearch notes:\n${notes || 'None.'}`,
      }],
    }],
    generationConfig: QUICK,
    safetySettings: safetySettings(state.override),
  }, (text) => parser.push(text), 'Writing');
  const text = parser.end();
  if (result.blocked && !text.summary) return { declined: result.blocked };

  const finished = finishArticle(article, text);
  if (finished.errors) {
    console.warn({ event: 'gemini_failure', reason: 'incomplete_article', missing: finished.errors });
    throw new ApiError(503, 'lookup_unavailable', {
      source: 'Gemini', step: 'Writing', model: env.GEMINI_MODEL || DEFAULT_MODEL,
      message: `The page came back incomplete (missing or too short: ${finished.errors.join(', ')}).`,
    });
  }
  const saved = { ...finished.article, ...(await pictures) };
  await saveMeme(db, saved, [query]);
  return { article: saved };
}

// options.override: the owner approved a declined search, so it can't be declined again.
export async function writeArticle(env, db, query, emit, options = {}) {
  if (!env.GEMINI_API_KEY) {
    throw new ApiError(503, 'lookup_unavailable', { source: 'Server', message: 'GEMINI_API_KEY isn’t set in the Pages project.' });
  }
  const state = { images: new Map(), research: [], override: Boolean(options.override) };

  // Everything worth knowing up front, fetched at the same time.
  const prefetch = {
    web: webSearch(env, query, state.override),
    existing: search(db, query, 5).catch(() => ({ results: [] })),
    pictures: searchImages(query).catch(() => []),
  };
  const partial = await prefetch.existing;
  if (partial.results.length && await isFragment(env, query, partial.results)) {
    emit({ type: 'unknown' });
    return { status: 'unknown' };
  }

  const found = await research(env, db, query, state, prefetch);
  const useExisting = async (article) => {
    await addAliases(db, article.slug, [query]);
    emit({ type: 'article', meme: article, card: toCard(article, query) });
    return { status: 'article', slug: article.slug };
  };
  if (found.status === 'existing') return useExisting(found.article);
  if (found.status === 'declined' || found.status === 'unknown') {
    emit({ type: found.status, reason: found.reason || null });
    return { status: found.status, reason: found.reason || null };
  }

  const written = await write(env, db, query, found.details, state, emit);
  if (written.existing) return useExisting(written.existing);
  if (written.declined) {
    emit({ type: 'declined', reason: written.declined });
    return { status: 'declined', reason: written.declined };
  }
  const card = toCard(written.article, normalize(query) !== normalize(written.article.title) ? query : null);
  emit({ type: 'done', meme: written.article, card });
  return { status: 'article', slug: written.article.slug };
}
