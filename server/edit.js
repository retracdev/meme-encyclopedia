// Saving the owner's changes to a page (PUT /api/memes/:slug, from public/js/editor.js).
//
//   { title, type, year, origin, creator, hero, cover, sections: [{ key, heading, blocks }] }
//
// Every field is optional; whatever is left out stays as it was. sections may include
// 'summary'. hero and cover are { url, alt, caption?, source? }, or null for no picture.
import { addAliases, getMeme, updateMeme } from './db.js';
import { cleanBlocks, plainText } from './content.js';
import { ApiError } from './http.js';
import { checkImageUrl } from './images.js';
import { cleanText } from './text.js';

function line(value, max) {
  return cleanText(typeof value === 'string' ? value : '', max).replace(/\n+/g, ' ');
}

function invalid(message) {
  return new ApiError(400, 'invalid_edit', { source: 'Editor', message });
}

async function picture(next, current, name, withCaption) {
  if (next === undefined) return current;
  if (next === null) return null;
  if (typeof next !== 'object') throw invalid(`The ${name} isn’t valid.`);
  const url = typeof next.url === 'string' ? next.url.trim() : '';
  if (!url) return null;
  let image;
  if (current && current.url === url) {
    image = { ...current };
  } else {
    // Only new links are checked, so a page with an old link that has since broken still saves.
    const checked = await checkImageUrl(url);
    if (!checked.ok) throw new ApiError(400, 'invalid_image', { source: 'Pictures', step: name, message: checked.reason });
    image = { url: checked.url, source: line(next.source, 40) || 'Link', width: null, height: null };
  }
  image.alt = line(next.alt, 200);
  if (withCaption) image.caption = line(next.caption, 240);
  else delete image.caption;
  return image;
}

export async function editMeme(db, slug, edit) {
  if (!edit || typeof edit !== 'object' || Array.isArray(edit)) throw invalid('Nothing to save.');
  const meme = await getMeme(db, slug);
  if (!meme) throw new ApiError(404, 'not_found');
  const next = { ...meme, sections: (meme.sections || []).map((s) => ({ ...s })) };

  const title = line(edit.title, 100);
  if (title) next.title = title;

  // "At a glance". An empty value clears it.
  for (const [key, max] of [['type', 40], ['origin', 120], ['creator', 120]]) {
    if (edit[key] !== undefined) next[key] = line(edit[key], max) || null;
  }
  if (edit.year !== undefined) {
    const year = edit.year === null || edit.year === '' ? null : Number(edit.year);
    if (year !== null && !(Number.isInteger(year) && year >= 1900 && year <= new Date().getUTCFullYear())) {
      throw invalid('“First seen” has to be a year, like 2013.');
    }
    next.year = year;
  }

  if (edit.sections !== undefined) {
    if (!Array.isArray(edit.sections)) throw invalid('The sections aren’t valid.');
    for (const change of edit.sections.slice(0, 20)) {
      if (!change || typeof change !== 'object') continue;
      const blocks = cleanBlocks(change.blocks);
      if (!blocks) throw invalid(`The “${String(change.key).slice(0, 40)}” section isn’t valid.`);
      if (change.key === 'summary') {
        next.summaryBlocks = blocks;
        next.summary = plainText(blocks, '[removed]').replace(/\n+/g, ' ').slice(0, 900);
        next.summaryHeading = line(change.heading, 80) || 'Summary';
        continue;
      }
      const section = next.sections.find((s) => s.key === change.key);
      if (!section) continue;
      section.heading = line(change.heading, 80) || section.heading;
      section.blocks = blocks;
      section.body = plainText(blocks);
      delete section.list;
    }
  }

  // Unedited pages without a top picture show the cover there (public/js/views.js heroOf).
  // Edited pages show exactly what's saved, so keep that picture explicitly.
  const hero = meme.editedAt ? meme.hero || null : meme.hero || meme.cover || null;
  next.hero = await picture(edit.hero, hero, 'top picture', true);
  next.cover = await picture(edit.cover, meme.cover || null, 'cover picture', false);
  next.editedAt = Date.now();

  await updateMeme(db, next);
  if (next.title !== meme.title) await addAliases(db, slug, [next.title]);
  return next;
}
