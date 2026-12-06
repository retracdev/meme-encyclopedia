import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { addAliases, allMemes, database, getMeme, recent, saveMeme, search, setLookup, getLookup, similarPages, claimLookup } from '../server/db.js';
import { lookUp, lookupState } from '../server/lookup.js';
import { blocked, safetySettings } from '../server/gemini.js';
import { cleanBlocks, plainText, REMOVED_TEXT } from '../server/content.js';
import { editMeme } from '../server/edit.js';
import { checkPictures, readVerdict, toBase64 } from '../server/imagecheck.js';
import { safeImageUrl } from '../server/images.js';
import { cleanList, cleanText, normalize, searchKey, slugify } from '../server/text.js';
import { emptyArticle, finishArticle, readDetails } from '../server/writer.js';
import { SectionStream, listItems } from '../server/sections.js';

// Just enough of Cloudflare D1's API on top of bun:sqlite to run the real queries.
function fakeD1() {
  const sqlite = new Database(':memory:');
  const statement = (sql, params = []) => ({
    bind: (...values) => statement(sql, values),
    first: async () => sqlite.query(sql).get(...params) ?? null,
    all: async () => ({ results: sqlite.query(sql).all(...params) }),
    run: async () => sqlite.query(sql).run(...params),
  });
  return {
    prepare: (sql) => {
      // Real D1 refuses LIKE patterns over about 50 bytes, which bun:sqlite allows. Page
      // names can be longer, so queries must not use LIKE at all.
      if (/\bLIKE\b/i.test(sql.replace(/--.*$/gm, ''))) throw new Error('D1_ERROR: LIKE or GLOB pattern too complex: SQLITE_ERROR');
      return statement(sql);
    },
    batch: async (statements) => Promise.all(statements.map((s) => s.run())),
  };
}

function article(overrides = {}) {
  return {
    slug: 'distracted-boyfriend', title: 'Distracted Boyfriend', aliases: ['Man Looking at Other Woman'],
    tags: ['stock photo', 'exploitable'], type: 'Exploitable', year: 2017, origin: 'Shutterstock',
    creator: 'Antonio Guillem', summary: 'A stock photo of a man turning to look at another woman.',
    sections: [], cover: null, hero: null, createdAt: Date.now(), ...overrides,
  };
}

describe('text', () => {
  test('normalize and searchKey', () => {
    expect(normalize('  Distracted   Boyfriend!! ')).toBe('distracted boyfriend');
    expect(normalize("Y'all Got Any More")).toBe('yall got any more');
    expect(searchKey('Doge meme')).toBe('doge');
    expect(searchKey('the doge memes')).toBe('doge');
    expect(searchKey('meme man')).toBe('meme man');
    expect(searchKey('meme')).toBe('meme');
  });

  test('slugify', () => {
    expect(slugify('This Is Fine')).toBe('this-is-fine');
    expect(slugify('!!!')).toBe('meme');
  });

  test('cleanText keeps paragraphs and drops markdown', () => {
    expect(cleanText('## Hi\nthere **bold**\n\n\nNext  para', 100)).toBe('Hi there bold\n\nNext para');
    expect(cleanText(42, 100)).toBe('');
  });

  test('cleanList removes duplicates', () => {
    expect(cleanList(['Doge', 'doge!', '', 'Shiba'], 5, 20)).toEqual(['Doge', 'Shiba']);
  });
});

describe('images', () => {
  test('only allows public https links', () => {
    expect(safeImageUrl('https://i.imgflip.com/1ur9b0.jpg')).toBe('https://i.imgflip.com/1ur9b0.jpg');
    expect(safeImageUrl('http://i.imgflip.com/1ur9b0.jpg')).toBeNull();
    expect(safeImageUrl('https://127.0.0.1/a.png')).toBeNull();
    expect(safeImageUrl('https://localhost/a.png')).toBeNull();
    expect(safeImageUrl('javascript:alert(1)')).toBeNull();
  });
});

describe('database', () => {
  test('creates tables, saves, and finds by alternate names', async () => {
    const db = await database({ DB: fakeD1() });
    await saveMeme(db, article(), ['guy looking back']);
    await saveMeme(db, article({ slug: 'doge', title: 'Doge', aliases: ['Shiba Inu meme'], tags: ['dog'], summary: 'A shiba inu with inner monologue.' }));

    const exact = await search(db, 'Distracted Boyfriend');
    expect(exact.exact.slug).toBe('distracted-boyfriend');
    expect(exact.exact.matchedAlias).toBeNull();

    const alias = await search(db, 'man looking at other woman');
    expect(alias.exact.slug).toBe('distracted-boyfriend');
    expect(alias.exact.matchedAlias).toBe('Man Looking at Other Woman');

    const fromSearch = await search(db, 'Guy looking back meme');
    expect(fromSearch.exact.slug).toBe('distracted-boyfriend');

    const partial = await search(db, 'distracted');
    expect(partial.exact).toBeNull();
    expect(partial.results.map((r) => r.slug)).toEqual(['distracted-boyfriend']);

    const bySummary = await search(db, 'shiba');
    expect(bySummary.results[0].slug).toBe('doge');

    expect((await search(db, '100%_')).results).toEqual([]);

    // A name already taken stays with its first article.
    await addAliases(db, 'doge', ['Distracted Boyfriend', 'Much Wow']);
    expect((await search(db, 'distracted boyfriend')).exact.slug).toBe('distracted-boyfriend');
    expect((await search(db, 'much wow')).exact.slug).toBe('doge');

    expect((await getMeme(db, 'doge')).title).toBe('Doge');
    expect((await recent(db)).length).toBe(2);

    // The All page: A to Z, a page at a time.
    const first = await allMemes(db, 0, 1);
    expect(first.memes.map((m) => m.slug)).toEqual(['distracted-boyfriend']);
    expect(first.next).toBe(1);
    const last = await allMemes(db, first.next, 1);
    expect(last.memes.map((m) => m.slug)).toEqual(['doge']);
    expect(last.next).toBe(null);
  });

  test('finds a page whose name is inside the search', async () => {
    const db = await database({ DB: fakeD1() });
    await saveMeme(db, article({ slug: '67', title: '67', aliases: ['Six Seven'], tags: ['brainrot'], summary: 'Kids shouting the numbers six seven.' }));
    await saveMeme(db, article());

    const kids = await search(db, '67 kids');
    expect(kids.exact).toBeNull();
    expect(kids.results.map((r) => r.slug)).toEqual(['67']);
    // Only whole words count: "167" and "678" aren't "67".
    expect((await search(db, '167 678')).results).toEqual([]);

    const similar = await similarPages(db, ['Sixty Seven Kids', 'six seven kids', '67 kid']);
    expect(similar.map((r) => r.slug)).toEqual(['67']);
    expect(await similarPages(db, ['Totally New Meme'])).toEqual([]);
  });

  test('only one request looks into a search at a time', async () => {
    const db = await database({ DB: fakeD1() });
    expect(await claimLookup(db, 'jupiter', 60000)).toBe(true);
    expect(await claimLookup(db, 'jupiter', 60000)).toBe(false); // someone's on it
    expect(await claimLookup(db, 'jupiter', -1)).toBe(true); // they took too long
    await setLookup(db, 'jupiter', 'failed');
    expect(await claimLookup(db, 'jupiter', 60000)).toBe(true); // they gave up
    await setLookup(db, 'jupiter', 'article', 'jupiter');
    expect(await claimLookup(db, 'other', 60000)).toBe(true);
  });

  test('database() is safe to call from many requests', async () => {
    const env = { DB: fakeD1() };
    const [a, b] = await Promise.all([database(env), database(env)]);
    expect(a).toBe(env.DB);
    expect(b).toBe(env.DB);
    expect(await database(env)).toBe(env.DB);
  });

  test('remembers lookups', async () => {
    const db = await database({ DB: fakeD1() });
    await setLookup(db, 'bad', 'declined');
    expect(lookupState(await getLookup(db, 'bad'))).toBe('declined');
    await setLookup(db, 'zzz', 'unknown');
    expect(lookupState(await getLookup(db, 'zzz'))).toBe('unknown');
    expect(lookupState({ outcome: 'unknown', created_at: 0 })).toBeNull();
    expect(lookupState(null)).toBeNull();
  });
});

describe('writer', () => {
  const images = new Map([['img1', { url: 'https://i.imgflip.com/wxica.jpg', source: 'Imgflip' }]]);
  const args = {
    title: 'This Is Fine', aliases: ['this is fine', 'This Is Fine Dog'], tags: ['webcomic', 'reaction', 'dog'],
    type: 'Reaction image', year: 2013, origin: 'Gunshow', creator: 'KC Green',
    cover_image_id: 'img1', cover_alt: 'A dog in a burning room', hero_image_id: '', hero_alt: '', hero_caption: '',
  };

  test('reads the details, adding the search as another name', () => {
    const { details, errors } = readDetails(args, images, 'fire dog meme');
    expect(errors).toBeUndefined();
    expect(details.aliases).toEqual(['This Is Fine Dog', 'fire dog meme']);
    expect(details.cover.url).toBe('https://i.imgflip.com/wxica.jpg');
    expect(details.hero.url).toBe(details.cover.url);
  });

  test('rejects made-up image ids', () => {
    const { errors } = readDetails({ ...args, cover_image_id: 'img9' }, images, 'x');
    expect(errors.some((e) => e.includes('img9'))).toBe(true);
  });

  test('finishes an article from streamed text', () => {
    const long = 'This is a sentence that is long enough to count as a real section of text.';
    const empty = emptyArticle('this-is-fine', readDetails(args, images, 'x').details);
    expect(empty.sections.map((s) => s.heading)).toEqual(['How it was created', 'How it spread', 'What it means', 'Notable examples', 'Where it is now']);
    const { article } = finishArticle(empty, {
      summary: long, how_it_was_created: long, how_it_spread: long, what_it_means: '',
      notable_examples: '- One.\n- Two.\n', where_it_is_now: long,
    });
    expect(article.summary).toBe(long);
    expect(article.sections.find((s) => s.key === 'notable_examples').list).toEqual(['One.', 'Two.']);
    expect(finishArticle(empty, { summary: 'short' }).errors).toContain('summary');
  });
});

describe('SectionStream', () => {
  const text = 'Sure!\n[SUMMARY]\nRickrolling is a prank.\n\nIt began in 2007.\n## [HOW_IT_WAS_CREATED]\nOn 4chan [sort of].\n' +
    '[NOTABLE_EXAMPLES]\n- Macy\'s parade.\n- [Not a marker] example.\n[WHERE_IT_IS_NOW]\nStill around.';
  const expected = {
    summary: 'Rickrolling is a prank.\n\nIt began in 2007.\n',
    how_it_was_created: 'On 4chan [sort of].\n',
    how_it_spread: '', what_it_means: '',
    notable_examples: '- Macy\'s parade.\n- [Not a marker] example.\n',
    where_it_is_now: 'Still around.',
  };

  for (const size of [1, 2, 3, 7, 1000]) {
    test(`splits sections when text arrives ${size} characters at a time`, () => {
      const seen = Object.fromEntries(Object.keys(expected).map((k) => [k, '']));
      const stream = new SectionStream((key, piece) => { seen[key] += piece; });
      for (let i = 0; i < text.length; i += size) stream.push(text.slice(i, i + size));
      const final = stream.end();
      for (const [key, value] of Object.entries(expected)) {
        expect(final[key].trim()).toBe(value.trim());
        expect(seen[key]).toBe(final[key]);
      }
    });
  }

  test('passes text on before the line is finished', () => {
    const pieces = [];
    const stream = new SectionStream((key, piece) => pieces.push(piece));
    stream.push('[SUMMARY]\nRickrolling is a pr');
    expect(pieces.join('')).toBe('Rickrolling is a pr');
  });

  test('list items', () => {
    expect(listItems('- One\n* Two\n3. Three\n\n')).toEqual(['One', 'Two', 'Three']);
  });
});

describe('Gemini errors', () => {
  test('a rate limit comes back with what Gemini said and how long to wait', async () => {
    const { generate } = await import('../server/gemini.js');
    const { describeError } = await import('../server/http.js');
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({
      error: {
        code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota.',
        details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '30.5s' }],
      },
    }), { status: 429 });
    try {
      const error = await generate({ GEMINI_API_KEY: 'x', GEMINI_MODEL: 'test-model' }, {}, 'Research').catch((e) => e);
      const described = describeError(error);
      expect(described.status).toBe(429);
      expect(described.error).toBe('rate_limited');
      expect(described.detail).toMatchObject({
        source: 'Gemini', step: 'Research', model: 'test-model', httpStatus: 429,
        status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota.', retryAfterSeconds: 31,
      });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test('unexpected errors keep their message', async () => {
    const { describeError } = await import('../server/http.js');
    const described = describeError(new Error('D1_ERROR: no such table'));
    expect(described).toMatchObject({ status: 500, error: 'server_error', detail: { message: 'D1_ERROR: no such table' } });
  });
});

describe('owner override', () => {
  test('explains why Google blocked an answer', () => {
    expect(blocked({ candidates: [{ finishReason: 'STOP' }] })).toBeNull();
    expect(blocked({
      candidates: [{ finishReason: 'SAFETY', safetyRatings: [{ category: 'HARM_CATEGORY_HATE_SPEECH', probability: 'HIGH' }, { category: 'HARM_CATEGORY_HARASSMENT', probability: 'NEGLIGIBLE' }] }],
    })).toBe('Gemini safety filter: SAFETY (hate speech)');
    expect(blocked({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }))
      .toBe('Gemini safety filter: PROHIBITED_CONTENT, which can’t be overridden');
  });

  test('turns the adjustable safety filters off only for an override', () => {
    expect(safetySettings(false)).toBeUndefined();
    const settings = safetySettings(true);
    expect(settings.length).toBe(4);
    expect(settings.every((s) => s.threshold === 'BLOCK_NONE')).toBe(true);
  });

  test('remembers why a search was declined', async () => {
    const db = await database({ DB: fakeD1() });
    await setLookup(db, 'keys keys keys', 'declined', null, 'Sounds like a slur');
    expect((await getLookup(db, 'keys keys keys')).note).toBe('Sounds like a slur');
  });

  test('an override looks into a declined search again', async () => {
    const env = { DB: fakeD1() };
    const db = await database(env);
    await setLookup(db, searchKey('keys keys keys'), 'declined', null, 'Sounds like a slur');

    const events = [];
    await lookUp(env, db, 'keys keys keys', (e) => events.push(e));
    expect(events).toEqual([{ type: 'declined', reason: 'Sounds like a slur' }]);

    // No GEMINI_API_KEY here, so the new attempt fails, but it does get past the decline.
    await expect(lookUp(env, db, 'keys keys keys', () => {}, { override: true })).rejects.toThrow();
    expect((await getLookup(db, searchKey('keys keys keys'))).outcome).toBe('failed');
  });
});

describe('editing', () => {
  test('the redaction message has no full stop', () => {
    expect(REMOVED_TEXT).toBe('This content has been removed by an administrator');
  });

  test('keeps only known blocks and styles', () => {
    const blocks = cleanBlocks([
      { t: 'p', c: [{ text: '  Hello ', b: true }, { text: 'there', b: true }, { text: ' friend', b: 'yes', onclick: 'x' }] },
      { t: 'script', c: [{ text: 'alert(1)' }] },
      { t: 'h1', c: [{ text: '<img src=x>' }] },
      { t: 'p', c: [{ removed: true }, { removed: true }, { text: ' after' }] },
      { t: 'ul', items: [[{ text: 'one' }], [], [{ text: ' ' }], [{ text: 'two', i: true }]] },
      { t: 'p', c: [{ text: '   ' }] },
    ]);
    expect(blocks).toEqual([
      { t: 'p', c: [{ text: 'Hello there', b: true }, { text: ' friend' }] },
      { t: 'h1', c: [{ text: '<img src=x>' }] },
      { t: 'p', c: [{ removed: true }, { text: ' after' }] },
      { t: 'ul', items: [[{ text: 'one' }], [{ text: 'two', i: true }]] },
    ]);
    expect(cleanBlocks('nope')).toBeNull();
  });

  test('plain text leaves redacted words out', () => {
    const blocks = [{ t: 'p', c: [{ text: 'Some ' }, { removed: true }, { text: ' words.' }] }, { t: 'ul', items: [[{ text: 'a' }], [{ text: 'b' }]] }];
    expect(plainText(blocks)).toBe('Some words.\n\na\nb');
    expect(plainText(blocks, '[removed]')).toBe('Some [removed] words.\n\na\nb');
  });

  test('saves the owner’s changes and redactions', async () => {
    const db = await database({ DB: fakeD1() });
    await saveMeme(db, article({ sections: [
      { key: 'how_it_was_created', heading: 'How it was created', body: 'Antonio Guillem took the photo in 2015.' },
      { key: 'how_it_spread', heading: 'How it spread', body: 'It spread on Twitter in 2017.' },
      { key: 'notable_examples', heading: 'Notable examples', list: ['Socialism', 'Me'] },
    ] }));
    const before = await getMeme(db, 'distracted-boyfriend');
    const saved = await editMeme(db, 'distracted-boyfriend', {
      title: 'Distracted Boyfriend (meme)',
      sections: [
        { key: 'summary', heading: 'Summary', blocks: [{ t: 'p', c: [{ text: 'A stock photo ', b: true }, { removed: true }, { text: ' turned meme.' }] }] },
        { key: 'how_it_spread', heading: 'Spread', blocks: [{ t: 'h2', c: [{ text: 'Twitter' }] }, { t: 'p', c: [{ text: 'It went everywhere.', u: true }] }] },
        { key: 'not_a_section', heading: 'x', blocks: [] },
      ],
      hero: null,
    });
    expect(saved.title).toBe('Distracted Boyfriend (meme)');
    expect(saved.summary).toBe('A stock photo [removed] turned meme.');
    expect(saved.summaryBlocks[0].c[1]).toEqual({ removed: true });
    const spread = saved.sections.find((s) => s.key === 'how_it_spread');
    expect(spread.heading).toBe('Spread');
    expect(spread.body).toBe('Twitter\n\nIt went everywhere.');
    expect(saved.hero).toBeNull();
    // Left out, so unchanged.
    expect(saved.cover).toEqual(before.cover);
    expect(saved.sections.find((s) => s.key === 'how_it_was_created')).toEqual(before.sections.find((s) => s.key === 'how_it_was_created'));

    expect(await getMeme(db, 'distracted-boyfriend')).toEqual(saved);
    // The new title finds the page; so does the old one.
    expect((await search(db, 'Distracted Boyfriend (meme)')).exact.slug).toBe('distracted-boyfriend');
    expect((await search(db, 'Distracted Boyfriend')).exact.slug).toBe('distracted-boyfriend');
  });

  test('a page with only a cover keeps it at the top after an edit', async () => {
    const db = await database({ DB: fakeD1() });
    const cover = { url: 'https://i.imgflip.com/1ur9b0.jpg', alt: 'Boyfriend', source: 'Imgflip' };
    await saveMeme(db, article({ cover, hero: null }));
    const saved = await editMeme(db, 'distracted-boyfriend', { title: 'Distracted Boyfriend!' });
    expect(saved.hero).toEqual({ ...cover, alt: 'Boyfriend' });
    expect(saved.cover).toEqual(cover);
  });

  test('refuses edits to pages that don’t exist', async () => {
    const db = await database({ DB: fakeD1() });
    await expect(editMeme(db, 'nope', { title: 'x' })).rejects.toMatchObject({ status: 404 });
    await expect(editMeme(db, 'nope', null)).rejects.toMatchObject({ status: 400 });
  });
});

describe('redactions', () => {
  const p = (...c) => ({ t: 'p', c });
  test('a redaction cut off into its own paragraph joins the sentence before it', () => {
    expect(cleanBlocks([p({ text: 'That character originated on 4chan in 2025' }), p({ removed: true })]))
      .toEqual([p({ text: 'That character originated on 4chan in 2025 ' }, { removed: true })]);
    expect(cleanBlocks([p({ text: 'Started in 2025' }), p({ removed: true }, { text: ' and spread.' })]))
      .toEqual([p({ text: 'Started in 2025 ' }, { removed: true }, { text: ' and spread.' })]);
  });

  test('a redacted paragraph after a finished sentence keeps its own line', () => {
    const blocks = [p({ text: 'It spread fast.' }), p({ removed: true })];
    expect(cleanBlocks(blocks)).toEqual(blocks);
    const afterHeading = [{ t: 'h1', c: [{ text: 'Origins' }] }, p({ removed: true })];
    expect(cleanBlocks(afterHeading)).toEqual(afterHeading);
  });
});

describe('editing "At a glance"', () => {
  test('saves, clears and checks the details', async () => {
    const db = await database({ DB: fakeD1() });
    await saveMeme(db, article());
    const saved = await editMeme(db, 'distracted-boyfriend', { type: 'Stock photo', year: 2015, origin: '', creator: '  Antonio  Guillem ' });
    expect(saved.type).toBe('Stock photo');
    expect(saved.year).toBe(2015);
    expect(saved.origin).toBeNull();
    expect(saved.creator).toBe('Antonio Guillem');
    expect((await editMeme(db, 'distracted-boyfriend', { year: null })).year).toBeNull();
    await expect(editMeme(db, 'distracted-boyfriend', { year: 'soon' })).rejects.toMatchObject({ status: 400 });
    await expect(editMeme(db, 'distracted-boyfriend', { year: 3000 })).rejects.toMatchObject({ status: 400 });
  });
});

describe('picture checks', () => {
  const answer = (text, extra = {}) => ({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP', ...extra }] });

  test('only a clear "safe" passes', () => {
    expect(readVerdict(answer('{"safe":true,"reason":"A dog."}'))).toEqual({ safe: true, reason: 'A dog.' });
    expect(readVerdict(answer('{"safe":false,"reason":"Holding a gun."}')).safe).toBe(false);
    expect(readVerdict(answer('{"safe":"yes"}')).safe).toBe(false);
    expect(readVerdict(answer('not json')).safe).toBe(false);
    expect(readVerdict({ promptFeedback: { blockReason: 'SAFETY' } }).safe).toBe(false);
  });

  test('base64 matches', () => {
    const bytes = new Uint8Array(100000).map((_, i) => i % 256);
    expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
  });

  test('uses whichever picture passed for both, and nothing when neither did', async () => {
    const realFetch = globalThis.fetch;
    // Each picture's bytes say whether Gemini will pass it: AQID is [1, 2, 3].
    globalThis.fetch = async (url, init) => {
      url = String(url);
      if (url.startsWith('https://img.example.com/')) {
        const bytes = url.endsWith('ok.jpg') ? [1, 2, 3] : [9, 9, 9];
        return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'image/jpeg' } });
      }
      const sent = JSON.parse(init.body).contents[0].parts[0].inlineData.data;
      return Response.json(answer(JSON.stringify({ safe: sent === 'AQID', reason: 'test' })));
    };
    try {
      const env = { GEMINI_API_KEY: 'test' };
      const ok = { url: 'https://img.example.com/ok.jpg', alt: 'ok' };
      const bad = { url: 'https://img.example.com/bad.jpg', alt: 'bad', caption: 'Nope' };
      expect(await checkPictures(env, { cover: ok, hero: bad })).toEqual({ cover: ok, hero: { ...ok, caption: '' } });
      expect(await checkPictures(env, { cover: bad, hero: { ...ok, caption: 'Hi' } })).toEqual({ cover: ok, hero: { ...ok, caption: 'Hi' } });
      expect(await checkPictures(env, { cover: bad, hero: bad })).toEqual({ cover: null, hero: null });
      expect(await checkPictures(env, { cover: null, hero: null })).toEqual({ cover: null, hero: null });
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
