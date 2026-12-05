import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { addAliases, database, getMeme, recent, saveMeme, search, setLookup, getLookup } from '../server/db.js';
import { lookupState } from '../server/lookup.js';
import { safeImageUrl } from '../server/images.js';
import { cleanList, cleanText, normalize, searchKey, slugify } from '../server/text.js';
import { buildArticle } from '../server/writer.js';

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
    prepare: (sql) => statement(sql),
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

describe('buildArticle', () => {
  const long = 'This is a sentence that is long enough to count as a real section of text.';
  const args = {
    title: 'This Is Fine', aliases: ['this is fine', 'This Is Fine Dog'], tags: ['webcomic', 'reaction', 'dog'],
    type: 'Reaction image', year: 2013, origin: 'Gunshow', creator: 'KC Green', summary: long,
    how_it_was_created: long, how_it_spread: long, what_it_means: long, where_it_is_now: long,
    notable_examples: ['One.', 'Two.'], cover_image_id: 'img1', cover_alt: 'A dog in a burning room',
    hero_image_id: '', hero_alt: '', hero_caption: '',
  };
  const images = new Map([['img1', { url: 'https://i.imgflip.com/wxica.jpg', source: 'Imgflip' }]]);

  test('builds the fixed sections', () => {
    const { article: a, errors } = buildArticle(args, images, 'this-is-fine');
    expect(errors).toBeUndefined();
    expect(a.sections.map((s) => s.heading)).toEqual(['How it was created', 'How it spread', 'What it means', 'Notable examples', 'Where it is now']);
    expect(a.aliases).toEqual(['This Is Fine Dog']);
    expect(a.cover.url).toBe('https://i.imgflip.com/wxica.jpg');
    expect(a.hero.url).toBe(a.cover.url);
  });

  test('rejects made-up image ids and thin sections', () => {
    const { errors } = buildArticle({ ...args, cover_image_id: 'img9', how_it_spread: 'short' }, images, 'x');
    expect(errors.some((e) => e.includes('img9'))).toBe(true);
    expect(errors.some((e) => e.includes('how_it_spread'))).toBe(true);
  });
});
