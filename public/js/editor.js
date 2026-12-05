/*
 * The owner's page editor: pictures, the title, section headings and rich text with a
 * toolbar (headings, bold, italic, underline, strikethrough, lists, quotes) and redaction.
 *
 * Redacting replaces the selected words with a mark. When the page is saved, those words are
 * gone for good and readers see "This content has been removed by an administrator".
 *
 * The text boxes use the browser's own editing (contenteditable and execCommand), so undo
 * and redo cover formatting and redactions too. Whatever the browser produces is read back
 * into blocks (public/js/content.js), so stray markup never reaches the server, which checks
 * everything again anyway (server/edit.js).
 */
(function () {
  'use strict';

  const { h, icon, heroOf, placeholder, safeUrl, sectionsOf, ORDER } = window.MemeViews;
  const C = window.MemeContent;

  const exec = (command, value = null) => {
    try {
      return document.execCommand(command, false, value);
    } catch {
      return false;
    }
  };

  // Heading 1 and 2 are drawn as h3 and h4: they sit under each section's own heading.
  const BLOCK_TAGS = { p: '<p>', h1: '<h3>', h2: '<h4>', quote: '<blockquote>' };

  const TOOLS = [
    { id: 'undo', label: 'Undo', icon: 'undo', run: () => exec('undo'), always: true },
    { id: 'redo', label: 'Redo', icon: 'redo', run: () => exec('redo'), always: true },
    null,
    { id: 'p', label: 'Normal text', icon: 'pilcrow', block: 'p' },
    { id: 'h1', label: 'Heading 1', text: 'H1', block: 'h1' },
    { id: 'h2', label: 'Heading 2', text: 'H2', block: 'h2' },
    null,
    { id: 'bold', label: 'Bold (Ctrl+B)', text: 'B', mark: 'bold' },
    { id: 'italic', label: 'Italic (Ctrl+I)', text: 'I', mark: 'italic' },
    { id: 'underline', label: 'Underline (Ctrl+U)', text: 'U', mark: 'underline' },
    { id: 'strike', label: 'Strikethrough', text: 'S', mark: 'strikeThrough' },
    null,
    { id: 'ul', label: 'Bulleted list', icon: 'list', list: 'ul' },
    { id: 'ol', label: 'Numbered list', icon: 'list-ordered', list: 'ol' },
    { id: 'quote', label: 'Quote', icon: 'quote', block: 'quote' },
    { id: 'clear', label: 'Clear formatting', icon: 'remove-formatting', run: () => exec('removeFormat') },
    null,
    { id: 'redact', label: 'Redact the selected text', icon: 'shield', text: 'Redact', danger: true },
  ];

  /* ---------- Single-line fields (title, headings) ---------- */

  function lineField(tag, value, label) {
    const el = h(tag, { contenteditable: 'plaintext-only', role: 'textbox', 'aria-label': label, spellcheck: 'true' }, value || '');
    el.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') event.preventDefault();
    });
    el.addEventListener('paste', (event) => {
      event.preventDefault();
      const text = (event.clipboardData && event.clipboardData.getData('text/plain')) || '';
      exec('insertText', text.replace(/\s+/g, ' '));
    });
    el.value = () => el.textContent.replace(/\s+/g, ' ').trim();
    return el;
  }

  /* ---------- Pictures ---------- */

  function pictureSlot(label, image, options) {
    let current = image && image.url
      ? { url: image.url, alt: image.alt || '', caption: image.caption || '', source: image.source || '' }
      : null;
    const preview = h('div.pic__preview');
    const url = h('input.field', { type: 'url', inputmode: 'url', placeholder: 'https://… link to a picture', 'aria-label': label + ' link', value: current ? current.url : '' });
    const alt = h('input.field', { type: 'text', placeholder: 'Describe the picture (for screen readers)', 'aria-label': label + ' description', maxlength: '200', value: current ? current.alt : '' });
    const caption = options.caption
      ? h('input.field', { type: 'text', placeholder: 'Caption (optional)', 'aria-label': label + ' caption', maxlength: '240', value: current ? current.caption : '' })
      : null;
    const find = h('button.chip-button', { type: 'button' }, icon('search'), 'Find pictures');
    const remove = h('button.chip-button', { type: 'button' }, icon('trash'), 'Remove');

    const draw = () => {
      const link = current && safeUrl(current.url);
      if (!link) {
        preview.replaceChildren(placeholder(options.title(), 'card'));
      } else {
        const img = h('img.pic__img', { src: link, alt: '', referrerpolicy: 'no-referrer', decoding: 'async' });
        img.addEventListener('error', () => img.replaceWith(h('p.pic__broken', null, 'That link doesn’t show a picture.')), { once: true });
        preview.replaceChildren(img);
      }
      remove.disabled = !current;
    };

    let timer = null;
    url.addEventListener('input', () => {
      const value = url.value.trim();
      current = value ? { ...(current || { alt: '', caption: '' }), url: value, source: 'Link' } : null;
      clearTimeout(timer);
      timer = setTimeout(draw, 400);
      options.onChange();
    });
    alt.addEventListener('input', () => {
      if (current) current.alt = alt.value;
      options.onChange();
    });
    if (caption) {
      caption.addEventListener('input', () => {
        if (current) current.caption = caption.value;
        options.onChange();
      });
    }
    remove.addEventListener('click', () => {
      current = null;
      url.value = '';
      alt.value = '';
      if (caption) caption.value = '';
      draw();
      options.onChange();
    });
    find.addEventListener('click', () => options.onFind(el));

    const el = h('div.pic', null,
      h('p.pic__label', null, label, h('span.pic__hint', null, options.hint)),
      preview,
      h('div.pic__fields', null, url, alt, caption, h('div.pic__buttons', null, find, remove)),
    );
    el.label = label;
    el.set = (picked) => {
      current = { url: picked.url, alt: picked.alt || (current && current.alt) || '', caption: (current && current.caption) || '', source: picked.source || 'Link' };
      url.value = current.url;
      alt.value = current.alt;
      draw();
      options.onChange();
    };
    el.value = () => {
      if (!current || !current.url.trim()) return null;
      const value = { url: current.url.trim(), alt: alt.value.trim(), source: current.source || 'Link' };
      if (caption) value.caption = caption.value.trim();
      return value;
    };
    draw();
    return el;
  }

  // Search results to pick a picture from, for whichever slot asked.
  function picker(findImages, defaultQuery) {
    let target = null;
    const input = h('input.field', { type: 'search', 'aria-label': 'Search for pictures', placeholder: 'Search for pictures' });
    const results = h('div.picker__results', { 'aria-live': 'polite' });
    const heading = h('p.picker__title');
    const close = h('button.chip-button', { type: 'button' }, icon('x'), 'Close');
    const form = h('form.picker__search', null, input, h('button.chip-button', { type: 'submit' }, icon('search'), 'Search'));
    const el = h('div.picker', { hidden: true }, h('div.picker__head', null, heading, close), form, results);

    let run = 0;
    const search = async () => {
      const q = input.value.trim();
      if (!q) return;
      const mine = ++run;
      results.replaceChildren(h('p.picker__note', null, 'Searching…'));
      let images;
      try {
        ({ images } = await findImages(q));
      } catch {
        if (mine === run) results.replaceChildren(h('p.picker__note', null, 'The picture search didn’t work. Try again, or paste a link.'));
        return;
      }
      if (mine !== run) return;
      if (!images.length) {
        results.replaceChildren(h('p.picker__note', null, 'No pictures found. Try another name, or paste a link.'));
        return;
      }
      results.replaceChildren(...images.map((image) => {
        const link = safeUrl(image.url);
        if (!link) return null;
        const button = h('button.picker__item', { type: 'button', title: image.title || '' },
          h('img', { src: link, alt: image.title || '', loading: 'lazy', referrerpolicy: 'no-referrer' }),
          h('span', null, image.source || ''));
        button.addEventListener('click', () => {
          if (target) target.set({ url: image.url, source: image.source, alt: defaultQuery() });
          el.hidden = true;
        });
        return button;
      }).filter(Boolean));
    };
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      search();
    });
    close.addEventListener('click', () => { el.hidden = true; });

    el.open = (slot) => {
      target = slot;
      heading.textContent = 'Choose the ' + slot.label.toLowerCase();
      el.hidden = false;
      if (!input.value) {
        input.value = defaultQuery();
        search();
      }
      input.focus();
    };
    return el;
  }

  /* ---------- Rich text ---------- */

  function richField(blocks, label, onChange) {
    const el = h('div.rt', { contenteditable: 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, spellcheck: 'true' },
      C.drawBlocks(blocks, { editing: true }));
    const ensureParagraph = () => {
      if (!el.firstChild || (el.childNodes.length === 1 && el.firstChild.nodeType === 1 && el.firstChild.tagName === 'BR')) {
        el.replaceChildren(h('p', null, h('br')));
      }
    };
    ensureParagraph();
    el.addEventListener('focus', () => exec('defaultParagraphSeparator', 'p'));
    el.addEventListener('input', () => {
      ensureParagraph();
      onChange();
    });
    // Pasted text arrives plain, so no outside styles or markup come with it.
    el.addEventListener('paste', (event) => {
      event.preventDefault();
      const text = (event.clipboardData && event.clipboardData.getData('text/plain')) || '';
      exec('insertText', text);
    });
    // No dropped files or pictures.
    el.addEventListener('drop', (event) => {
      if (event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files.length) event.preventDefault();
    });
    return el;
  }

  // Redactions as the browser left them after an edit: put each one back exactly.
  function tidyRemoved(root) {
    root.querySelectorAll('[data-removed]').forEach((mark) => {
      const fresh = C.removedMark(true);
      mark.replaceWith(fresh);
      // Left outside any paragraph (the selection ran to the end of one): back onto the end
      // of the paragraph before, so it flows on with the text.
      const before = fresh.previousElementSibling;
      if (fresh.parentNode === root && before && before.tagName === 'P') {
        if (before.lastChild && before.lastChild.nodeName === 'BR') before.lastChild.remove();
        before.append(' ', fresh);
      }
    });
  }

  /* ---------- The editor ---------- */

  // options: { findImages(q), onSave(edit) -> Promise, onCancel(), errorNotice(error) }
  function editor(meme, options) {
    let changed = () => {};
    const onChange = () => changed();

    const title = lineField('h1.article__title.edit-line', meme.title, 'Page title');
    title.addEventListener('input', onChange);

    const hero = pictureSlot('Top picture', heroOf(meme), {
      caption: true, hint: 'At the top of the page', title: () => title.value() || meme.title, onChange, onFind: (slot) => pick.open(slot),
    });
    const cover = pictureSlot('Cover picture', meme.cover, {
      caption: false, hint: 'On search results and the home page', title: () => title.value() || meme.title, onChange, onFind: (slot) => pick.open(slot),
    });
    const pick = picker(options.findImages, () => title.value() || meme.title);

    // "At a glance"
    const glanceField = (label, value, attrs) => {
      const input = h('input.field', { type: 'text', value: value == null ? '' : String(value), ...attrs });
      input.addEventListener('input', onChange);
      return { input, el: h('label.glance__field', null, h('span.glance__label', null, label), input) };
    };
    const glance = {
      type: glanceField('Type', meme.type, { maxlength: '40', placeholder: 'e.g. Reaction image' }),
      year: glanceField('First seen', meme.year, { inputmode: 'numeric', maxlength: '4', placeholder: 'e.g. 2013', pattern: '[0-9]{4}' }),
      origin: glanceField('Origin', meme.origin, { maxlength: '120', placeholder: 'e.g. Gunshow webcomic (#648)' }),
      creator: glanceField('Creator', meme.creator, { maxlength: '120', placeholder: 'e.g. K.C. Green' }),
    };
    const glanceValues = () => {
      const year = glance.year.input.value.trim();
      return {
        type: glance.type.input.value.trim(),
        year: year ? (/^\d+$/.test(year) ? Number(year) : year) : null,
        origin: glance.origin.input.value.trim(),
        creator: glance.creator.input.value.trim(),
      };
    };

    // Every section, empty ones too, so text can be added to any of them.
    const sections = sectionsOf(meme)
      .sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key))
      .map((s) => {
        const heading = lineField('span.edit-line', s.heading, 'Section heading');
        heading.addEventListener('input', onChange);
        const text = richField(C.blocksOf(s), s.heading + ' text', onChange);
        const el = h('section.sec.sec--edit' + (s.key === 'summary' ? '.sec--summary' : ''), null, h('h2', null, heading), text);
        return { key: s.key, heading, text, el };
      });

    /* Toolbar */
    const hint = h('p.editor__hint', { role: 'status', 'aria-live': 'polite' });
    let hintTimer = null;
    const say = (message) => {
      hint.textContent = message;
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => { hint.textContent = ''; }, 3500);
    };

    const activeText = () => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return null;
      const node = sel.anchorNode;
      const found = sections.find((s) => s.text.contains(node));
      return found ? found.text : null;
    };

    // Which kind of block the cursor is in.
    const currentBlock = (root) => {
      let node = window.getSelection().anchorNode;
      if (node && node.nodeType !== 1) node = node.parentNode;
      if (!node || !root.contains(node)) return null;
      const li = node.closest('li');
      if (li && root.contains(li)) return li.parentNode.tagName === 'OL' ? 'ol' : 'ul';
      while (node && node.parentNode !== root) node = node.parentNode;
      if (!node || node.nodeType !== 1) return 'p';
      return { H1: 'h1', H2: 'h1', H3: 'h1', H4: 'h2', H5: 'h2', H6: 'h2', BLOCKQUOTE: 'quote' }[node.tagName] || 'p';
    };

    const redact = (root) => {
      const sel = window.getSelection();
      if (!sel.rangeCount || sel.isCollapsed || !sel.toString().trim()) {
        say('Select the words to redact first.');
        return;
      }
      const range = sel.getRangeAt(0);
      if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
        say('Select words inside one section at a time.');
        return;
      }
      // insertHTML keeps it in the browser's undo history. The markup is our own, fixed.
      if (!exec('insertHTML', C.removedMark(true).outerHTML)) {
        range.deleteContents();
        range.insertNode(C.removedMark(true));
        sel.collapseToEnd();
      }
      tidyRemoved(root);
      say('Redacted. Readers will see that it was removed by an administrator.');
      onChange();
    };

    const buttons = [];
    const toolbar = h('div.editor__tools', { role: 'toolbar', 'aria-label': 'Formatting' }, TOOLS.map((tool) => {
      if (!tool) return h('span.editor__sep', { 'aria-hidden': 'true' });
      const button = h('button.tool' + (tool.danger ? '.tool--danger' : '') + (tool.text && !tool.icon ? '.tool--' + tool.id : ''), {
        type: 'button', title: tool.label, 'aria-label': tool.label,
      }, tool.icon ? icon(tool.icon) : null, tool.text ? h('span', null, tool.text) : null);
      // Keeps the selection in the text while the button is pressed.
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('click', () => {
        const root = activeText();
        if (!root && !tool.always) {
          say('Click into the text you want to change first.');
          return;
        }
        if (tool.run) tool.run();
        else if (tool.mark) exec(tool.mark);
        else if (tool.list) exec(tool.list === 'ul' ? 'insertUnorderedList' : 'insertOrderedList');
        else if (tool.block) exec('formatBlock', currentBlock(root) === tool.block && tool.block !== 'p' ? BLOCK_TAGS.p : BLOCK_TAGS[tool.block]);
        else if (tool.id === 'redact') return redact(root);
        if (root) tidyRemoved(root);
        onChange();
        refresh();
      });
      if (tool.mark || tool.block || tool.list) buttons.push({ tool, button });
      return button;
    }));

    const refresh = () => {
      const root = activeText();
      const block = root ? currentBlock(root) : null;
      for (const { tool, button } of buttons) {
        let on = false;
        if (root && tool.mark) {
          try {
            on = document.queryCommandState(tool.mark);
          } catch {
            on = false;
          }
        } else if (root) {
          on = block === (tool.block || tool.list);
        }
        button.classList.toggle('is-on', on);
        button.setAttribute('aria-pressed', String(on));
      }
    };

    const status = h('div.editor__status');
    const cancel = h('button.chip-button', { type: 'button' }, icon('x'), 'Cancel');
    const save = h('button.save-button', { type: 'button' }, icon('check'), 'Save');
    const cancel2 = h('button.chip-button', { type: 'button' }, icon('x'), 'Cancel');
    const save2 = h('button.save-button', { type: 'button' }, icon('check'), 'Save changes');

    const el = h('article.article.article--editing', null,
      h('div.editor__bar', null,
        h('div.editor__row', null,
          h('p.editor__badge', null, icon('pencil'), 'Editing'),
          h('div.editor__actions', null, cancel, save),
        ),
        toolbar,
        hint,
      ),
      status,
      h('section.pics', { 'aria-label': 'Pictures' }, h('div.pics__slots', null, hero, cover), pick),
      h('section.glance', { 'aria-label': 'At a glance' }, h('p.info__title', null, 'At a glance'),
        h('div.glance__fields', null, Object.values(glance).map((f) => f.el))),
      h('header.article__head', null, title),
      h('div.article__body.article__body--edit', null, sections.map((s) => s.el)),
      h('div.article__foot', null, cancel2, save2),
    );

    /* Changes and saving */
    const snapshot = () => ({
      title: title.value(),
      glance: glanceValues(),
      hero: hero.value(),
      cover: cover.value(),
      sections: sections.map((s) => ({ key: s.key, heading: s.heading.value(), blocks: C.readBlocks(s.text) })),
    });
    const start = snapshot();
    const startJson = Object.fromEntries(Object.entries(start).map(([k, v]) => [k, JSON.stringify(v)]));
    const startSections = new Map(start.sections.map((s) => [s.key, JSON.stringify(s)]));

    // Only what changed, so untouched parts of the page stay exactly as they were.
    const changes = () => {
      const now = snapshot();
      const edit = {};
      if (JSON.stringify(now.title) !== startJson.title && now.title) edit.title = now.title;
      const glanceBefore = JSON.parse(startJson.glance);
      for (const key of Object.keys(now.glance)) {
        if (now.glance[key] !== glanceBefore[key]) edit[key] = now.glance[key];
      }
      if (JSON.stringify(now.hero) !== startJson.hero) edit.hero = now.hero;
      if (JSON.stringify(now.cover) !== startJson.cover) edit.cover = now.cover;
      const sectionChanges = now.sections.filter((s) => JSON.stringify(s) !== startSections.get(s.key));
      if (sectionChanges.length) edit.sections = sectionChanges;
      return edit;
    };
    let dirty = false;
    changed = () => {
      dirty = Object.keys(changes()).length > 0;
      save.disabled = save2.disabled = !dirty;
    };
    changed();
    el.isDirty = () => dirty;

    let saving = false;
    const doSave = async () => {
      if (saving) return;
      const edit = changes();
      if (!Object.keys(edit).length) return;
      saving = true;
      save.disabled = save2.disabled = true;
      save.lastChild.textContent = 'Saving…';
      status.replaceChildren();
      try {
        await options.onSave(edit);
      } catch (error) {
        status.replaceChildren(options.errorNotice(error));
        status.scrollIntoView({ block: 'nearest' });
        save.lastChild.textContent = 'Save';
        saving = false;
        changed();
      }
    };
    save.addEventListener('click', doSave);
    save2.addEventListener('click', doSave);
    const doCancel = () => {
      if (dirty && !window.confirm('Throw away your changes to this page?')) return;
      options.onCancel();
    };
    cancel.addEventListener('click', doCancel);
    cancel2.addEventListener('click', doCancel);

    el.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        doSave();
      }
    });
    const onSelection = () => {
      if (el.isConnected) refresh();
      else document.removeEventListener('selectionchange', onSelection);
    };
    document.addEventListener('selectionchange', onSelection);
    refresh();
    return el;
  }

  window.MemeEditor = { editor };
})();
