// Article text edited by the owner (public/js/editor.js). It's stored as a short list of
// blocks with a few text styles, never as HTML, so a saved page can't carry markup:
//
//   { t: 'p' | 'h1' | 'h2' | 'quote', c: [piece, ...] }   a paragraph, heading or quote
//   { t: 'ul' | 'ol', items: [[piece, ...], ...] }       a bulleted or numbered list
//
// A piece is { text, b?, i?, u?, s? } (bold, italic, underline, strikethrough), or
// { removed: true } where the owner redacted something. Redacted text is gone for good; the
// page shows REMOVED_TEXT in its place.

export const REMOVED_TEXT = 'This content has been removed by an administrator';

const MARKS = ['b', 'i', 'u', 's'];
const TEXT_BLOCKS = new Set(['p', 'h1', 'h2', 'quote']);
const LIST_BLOCKS = new Set(['ul', 'ol']);
const MAX_BLOCKS = 80;
const MAX_ITEMS = 40;
const MAX_PIECES = 400;
const MAX_CHARS = 15000; // per section

function cleanString(value) {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f​﻿]/g, '')
    .replace(/ /g, ' ')
    .replace(/[ \t]+/g, ' ');
}

function sameMarks(a, b) {
  return MARKS.every((m) => Boolean(a[m]) === Boolean(b[m]));
}

function cleanPieces(list, budget) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const piece of list.slice(0, MAX_PIECES)) {
    if (!piece || typeof piece !== 'object') continue;
    const last = out[out.length - 1];
    if (piece.removed === true) {
      if (!(last && last.removed)) out.push({ removed: true });
      continue;
    }
    if (typeof piece.text !== 'string' || budget.left <= 0) continue;
    const text = cleanString(piece.text).slice(0, budget.left);
    if (!text) continue;
    budget.left -= text.length;
    const marks = {};
    for (const m of MARKS) if (piece[m] === true) marks[m] = true;
    if (last && !last.removed && sameMarks(last, marks)) last.text += text;
    else out.push({ text, ...marks });
  }
  for (const p of out) {
    if (!p.removed) p.text = p.text.replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').replace(/ {2,}/g, ' ');
  }
  // No spaces or line breaks at either end.
  while (out.length && !out[0].removed && !(out[0].text = out[0].text.replace(/^\s+/, ''))) out.shift();
  while (out.length && !out[out.length - 1].removed && !(out[out.length - 1].text = out[out.length - 1].text.replace(/\s+$/, ''))) out.pop();
  return out;
}

// The blocks with anything unexpected dropped, or null if it isn't a list at all.
export function cleanBlocks(value) {
  if (!Array.isArray(value)) return null;
  const budget = { left: MAX_CHARS };
  const blocks = [];
  for (const block of value.slice(0, MAX_BLOCKS)) {
    if (!block || typeof block !== 'object') continue;
    if (LIST_BLOCKS.has(block.t)) {
      const items = (Array.isArray(block.items) ? block.items : [])
        .slice(0, MAX_ITEMS).map((item) => cleanPieces(item, budget)).filter((item) => item.length);
      if (items.length) blocks.push({ t: block.t, items });
    } else if (TEXT_BLOCKS.has(block.t)) {
      const c = cleanPieces(block.c, budget);
      if (c.length) blocks.push({ t: block.t, c });
    }
  }
  return blocks;
}

// The words alone, for search and for cards. removed stands in for redacted parts.
export function plainText(blocks, removed = '') {
  const line = (pieces) => pieces.map((p) => (p.removed ? removed : p.text)).join('').replace(/[ \t]+/g, ' ').trim();
  return (blocks || [])
    .map((b) => (b.items ? b.items.map(line).filter(Boolean).join('\n') : line(b.c)))
    .filter(Boolean)
    .join('\n\n');
}
