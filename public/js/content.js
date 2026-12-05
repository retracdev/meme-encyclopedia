/*
 * Article text as blocks (see server/content.js): drawing it, and reading it back out of the
 * editor. Everything is built as elements and text, never from HTML.
 *
 *   { t: 'p' | 'h1' | 'h2' | 'quote', c: [piece, ...] }
 *   { t: 'ul' | 'ol', items: [[piece, ...], ...] }
 *   piece: { text, b?, i?, u?, s? } or { removed: true }
 */
(function () {
  'use strict';

  const { h, icon } = window.MemeViews;

  // No full stop, on purpose.
  const REMOVED_TEXT = 'This content has been removed by an administrator';

  // Headings inside a section sit under the section's own h2.
  const TAGS = { p: 'p', h1: 'h3.rt-h1', h2: 'h4.rt-h2', quote: 'blockquote.rt-quote', ul: 'ul.rt-list', ol: 'ol.rt-list' };
  const MARK_TAGS = [['b', 'strong'], ['i', 'em'], ['u', 'u'], ['s', 's']];

  /* ---------- Drawing ---------- */

  // A section's blocks. Pages nobody has edited only have plain text (body) or a list.
  function blocksOf(section) {
    if (Array.isArray(section.blocks)) return section.blocks;
    const plain = (text) => [{ text }];
    if (section.list) return section.list.length ? [{ t: 'ul', items: section.list.map(plain) }] : [];
    return String(section.body || '').split(/\n{2,}/)
      .map((p) => p.replace(/\s*\n\s*/g, ' ').trim())
      .filter(Boolean)
      .map((p) => ({ t: 'p', c: plain(p) }));
  }

  function removedMark(editing) {
    return h('span.removed', editing
      ? { contenteditable: 'false', dataset: { removed: '' } }
      : { role: 'note' },
    // The shield stays with the first word, so a line never ends on the icon alone.
    h('span.removed__start', null, icon('shield', 'removed__icon'), REMOVED_TEXT.split(' ')[0]),
    REMOVED_TEXT.slice(REMOVED_TEXT.indexOf(' ')));
  }

  function textWithBreaks(text) {
    const parts = text.split('\n');
    return parts.flatMap((part, i) => (i ? [h('br'), part] : [part])).filter((p) => p !== '');
  }

  function drawPieces(pieces, editing) {
    return (pieces || []).map((piece) => {
      if (piece.removed) return removedMark(editing);
      let node = textWithBreaks(String(piece.text || ''));
      for (const [mark, tag] of MARK_TAGS) {
        if (piece[mark]) node = h(tag, null, node);
      }
      return node;
    });
  }

  // A redaction that ended up as a paragraph of its own, straight after a sentence it cuts
  // off ("…originated on 4chan in 2025" then the redaction), goes back on the end of that
  // sentence, so it flows on and wraps with the text. Browsers do this when the selected words
  // run to the end of a paragraph. A whole paragraph that was redacted keeps its own line.
  const OPEN_ENDING = /[^.!?:;…"”'’)\]]$/;

  function joinStrayRedactions(blocks) {
    const out = [];
    for (const block of blocks) {
      const prev = out[out.length - 1];
      const last = prev && prev.t === 'p' && prev.c[prev.c.length - 1];
      if (block.t === 'p' && block.c[0] && block.c[0].removed && last && !last.removed && OPEN_ENDING.test(last.text)) {
        out[out.length - 1] = { t: 'p', c: [...prev.c.slice(0, -1), { ...last, text: last.text + ' ' }, ...block.c] };
        continue;
      }
      out.push(block);
    }
    return out;
  }

  // options.editing: drawn inside the editor. options.listClass: extra class for lists.
  function drawBlocks(blocks, options = {}) {
    return joinStrayRedactions(blocks || []).map((block) => {
      const tag = TAGS[block.t];
      if (!tag) return null;
      if (block.items) {
        const listTag = options.listClass && block.t === 'ul' ? tag + '.' + options.listClass : tag;
        return h(listTag, null, block.items.map((item) => h('li', null, drawPieces(item, options.editing))));
      }
      return h(tag, null, drawPieces(block.c, options.editing));
    }).filter(Boolean);
  }

  /* ---------- Reading the editor ---------- */

  const BLOCK_TYPES = {
    P: 'p', DIV: 'p', SECTION: 'p', ARTICLE: 'p',
    H1: 'h1', H2: 'h1', H3: 'h1', H4: 'h2', H5: 'h2', H6: 'h2',
    BLOCKQUOTE: 'quote', PRE: 'p', UL: 'ul', OL: 'ol',
  };
  const BLOCKISH = new Set([...Object.keys(BLOCK_TYPES), 'LI', 'TABLE', 'TR', 'FIGURE']);
  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'IMG', 'SVG', 'svg', 'VIDEO', 'AUDIO', 'IFRAME', 'OBJECT', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT']);

  function isRemoved(node) {
    return node.nodeType === 1 && node.hasAttribute('data-removed');
  }

  // Styles browsers sometimes write instead of tags.
  function marksOf(el, marks) {
    const next = { ...marks };
    const tag = el.tagName;
    if (tag === 'B' || tag === 'STRONG') next.b = true;
    if (tag === 'I' || tag === 'EM') next.i = true;
    if (tag === 'U' || tag === 'INS') next.u = true;
    if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') next.s = true;
    const style = el.style;
    if (style) {
      const weight = style.fontWeight;
      if (weight === 'bold' || weight === 'bolder' || Number(weight) >= 600) next.b = true;
      if (weight === 'normal' || (Number(weight) && Number(weight) < 600)) delete next.b;
      if (style.fontStyle === 'italic') next.i = true;
      const line = style.textDecorationLine || style.textDecoration || '';
      if (line.includes('underline')) next.u = true;
      if (line.includes('line-through')) next.s = true;
    }
    return next;
  }

  function readPieces(node, marks = {}, out = []) {
    if (node.nodeType === 3) {
      const text = node.data.replace(/[​﻿]/g, '').replace(/ /g, ' ').replace(/[\r\n\t]+/g, ' ');
      if (text) out.push({ text, ...marks });
      return out;
    }
    if (node.nodeType !== 1 || SKIP.has(node.tagName)) return out;
    if (isRemoved(node)) {
      out.push({ removed: true });
      return out;
    }
    if (node.tagName === 'BR') {
      out.push({ text: '\n', ...marks });
      return out;
    }
    const inner = marksOf(node, marks);
    let first = true;
    for (const child of node.childNodes) {
      // Paragraphs inside a quote or list item become line breaks.
      if (child.nodeType === 1 && BLOCKISH.has(child.tagName) && !first) out.push({ text: '\n' });
      readPieces(child, inner, out);
      first = false;
    }
    return out;
  }

  // Tidies pieces the way the server will: joined where the styles match, no spaces at
  // either end, a single redaction mark for redactions next to each other.
  function tidy(pieces) {
    const keys = ['b', 'i', 'u', 's'];
    const out = [];
    for (const piece of pieces) {
      const last = out[out.length - 1];
      if (piece.removed) {
        if (!(last && last.removed)) out.push({ removed: true });
        continue;
      }
      if (last && !last.removed && keys.every((k) => Boolean(last[k]) === Boolean(piece[k]))) last.text += piece.text;
      else out.push({ ...piece });
    }
    for (const p of out) if (!p.removed) p.text = p.text.replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').replace(/ {2,}/g, ' ');
    while (out.length && !out[0].removed && !(out[0].text = out[0].text.replace(/^\s+/, ''))) out.shift();
    while (out.length && !out[out.length - 1].removed && !(out[out.length - 1].text = out[out.length - 1].text.replace(/\s+$/, ''))) out.pop();
    return out;
  }

  // The editor's contents as blocks.
  function readBlocks(root) {
    const blocks = [];
    let loose = [];
    const flush = () => {
      const c = tidy(loose);
      if (c.length) blocks.push({ t: 'p', c });
      loose = [];
    };
    for (const node of root.childNodes) {
      const type = node.nodeType === 1 && !isRemoved(node) ? BLOCK_TYPES[node.tagName] : null;
      if (!type) {
        if (node.nodeType === 1 && node.tagName === 'BR') flush();
        else readPieces(node, {}, loose);
        continue;
      }
      flush();
      if (type === 'ul' || type === 'ol') {
        const items = [...node.children].filter((li) => li.tagName === 'LI')
          .map((li) => tidy(readPieces(li))).filter((item) => item.length);
        if (items.length) blocks.push({ t: type, items });
        continue;
      }
      // A plain wrapper holding paragraphs (some browsers nest them): read each one.
      const nested = type === 'p' && [...node.children].some((c) => BLOCK_TYPES[c.tagName]);
      if (nested) {
        blocks.push(...readBlocks(node));
        continue;
      }
      const c = tidy(readPieces(node));
      if (c.length) blocks.push({ t: type, c });
    }
    flush();
    return joinStrayRedactions(blocks);
  }

  // The words alone (redactions as [removed]), for cards while editing.
  function plainText(blocks) {
    const line = (pieces) => pieces.map((p) => (p.removed ? '[removed]' : p.text)).join('');
    return (blocks || []).map((b) => (b.items ? b.items.map(line).join(' ') : line(b.c))).join(' ').trim();
  }

  window.MemeContent = { REMOVED_TEXT, blocksOf, drawBlocks, removedMark, readBlocks, plainText };
})();
