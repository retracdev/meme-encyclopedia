/*
 * Builds the pieces of each page. Everything from the API is set as text, never as HTML.
 * Pages still being written are drawn the same way and updated as their text arrives.
 */
(function () {
  'use strict';

  // The order sections are written in.
  const ORDER = ['summary', 'how_it_was_created', 'how_it_spread', 'what_it_means', 'notable_examples', 'where_it_is_now'];

  // h('p.note', { href }, 'text', child, [more, [children]]) -> element
  function h(tag, attrs, ...children) {
    const [name, ...classes] = tag.split('.');
    const el = document.createElement(name || 'div');
    if (classes.length) el.className = classes.join(' ');
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === null || value === undefined || value === false) continue;
        if (key === 'dataset') Object.assign(el.dataset, value);
        else el.setAttribute(key, value === true ? '' : value);
      }
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      el.append(child instanceof Node ? child : String(child));
    }
    return el;
  }

  function icon(name, extra) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'ico' + (extra ? ' ' + extra : ''));
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-' + name);
    svg.append(use);
    return svg;
  }

  function dots() {
    return h('span.dots', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
  }

  function safeUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' ? url.href : null;
    } catch {
      return null;
    }
  }

  function memeHref(slug) {
    return '/meme/' + encodeURIComponent(slug);
  }

  // A stand-in when there's no picture, or it fails to load: the first letter on a tile.
  function placeholder(title, size) {
    const letter = (String(title || '?').match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase();
    return h('div.ph' + (size ? '.ph--' + size : ''), { 'aria-hidden': 'true' }, h('span', null, letter));
  }

  function picture(image, title, className) {
    const size = className === 'card__img' ? 'card' : 'hero';
    // Still being checked before it can be shown (server/imagecheck.js).
    if (image && image.pending) {
      return h('div.pic-loading.pic-loading--' + size, { role: 'status' }, dots(), h('span', null, 'Loading image'));
    }
    const url = image && safeUrl(image.url);
    if (!url) return placeholder(title, size);
    const img = h('img.' + className, {
      src: url, alt: image.alt || title, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer',
    });
    img.addEventListener('error', () => img.replaceWith(placeholder(title, size)), { once: true });
    return img;
  }

  // Text as it's being written: paragraphs split on blank lines, single breaks as spaces.
  function paragraphs(text) {
    return String(text || '').split(/\n{2,}/).map((p) => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  }

  function listItems(text) {
    return String(text || '').split('\n')
      .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
      .filter(Boolean);
  }

  /* ---------- Cards ---------- */

  function card(meme, options = {}) {
    const meta = [meme.type, meme.year].filter(Boolean).join(' · ');
    const summary = h('p.card__summary', null, meme.summary || '');
    const media = h('div.card__media', null, picture(meme.cover, meme.title, 'card__img'));
    let coverKey = JSON.stringify(meme.cover || null);
    const el = h('a.card', { href: memeHref(meme.slug), dataset: { link: '' } },
      media,
      h('div.card__body', null,
        h('h3.card__title', null, meme.title),
        meta ? h('p.card__meta', null, meta) : null,
        meme.matchedAlias ? h('p.card__alias', null, icon('tag'), 'Also known as ', h('b', null, meme.matchedAlias)) : null,
        summary,
        options.writing ? h('p.writing', null, dots(), 'Writing the page…') : null,
        meme.tags && meme.tags.length
          ? h('ul.tags', { 'aria-label': 'Tags' }, meme.tags.slice(0, 5).map((t) => h('li.tag', null, t)))
          : null,
      ),
    );
    // Lets a card for a page being written keep up with it.
    el.update = (next, writing) => {
      summary.textContent = next.summary || '';
      // The cover arrives once it's been checked.
      const key = JSON.stringify(next.cover || null);
      if (key !== coverKey) {
        coverKey = key;
        media.replaceChildren(picture(next.cover, next.title, 'card__img'));
      }
      const note = el.querySelector('.writing');
      if (note && !writing) note.remove();
    };
    return el;
  }

  function skeletonCard(query) {
    return h('div.card.card--pending', { role: 'status' },
      h('div.card__media', null, h('div.shimmer')),
      h('div.card__body', null,
        h('p.card__pending', null, dots(), 'Digging through the archives for ', h('b', null, '“' + query + '”'), '…'),
        h('div.line.line--wide'), h('div.line'), h('div.line.line--short'),
      ),
    );
  }

  function notice(kind, title, text) {
    const icons = { declined: 'shield', unknown: 'help', error: 'alert' };
    return h('div.notice.notice--' + kind, { role: 'status' },
      icon(icons[kind] || 'help', 'notice__icon'),
      h('div', null, h('p.notice__title', null, title), text ? h('p.notice__text', null, text) : null),
    );
  }

  /* ---------- Home ---------- */

  const SUGGESTIONS = ['Distracted Boyfriend', 'This Is Fine', 'Doge', 'Rickroll', 'Hide the Pain Harold', 'Woman Yelling at a Cat'];

  function home(recent) {
    const wrap = h('div.home');
    wrap.append(h('div.suggest', null,
      h('span.suggest__label', null, 'Try'),
      SUGGESTIONS.map((s) => h('a.chip', { href: '/search?q=' + encodeURIComponent(s), dataset: { link: '' } }, s)),
    ));
    wrap.append(h('div.section-head', null,
      h('h2.section-title', null, icon('book'), 'Recently added'),
      h('a.see-all', { href: '/all', dataset: { link: '' } }, 'See all', icon('arrow-right')),
    ));
    if (recent && recent.length) {
      wrap.append(h('div.grid', null, recent.map((m) => card(m))));
    } else if (recent) {
      wrap.append(h('p.empty', null, 'The shelves are empty. Search for any meme to add the first page.'));
    } else {
      wrap.append(h('div.grid', null, [0, 1, 2].map(() => h('div.card.card--ghost', null, h('div.card__media', null, h('div.shimmer'))))));
    }
    return wrap;
  }

  /* ---------- All pages ---------- */

  // The "All" page: every article A to Z. app.js adds cards to the grid as you scroll.
  function allPage() {
    const grid = h('div.grid');
    const status = h('div.all__status');
    const total = h('p.all__total');
    const el = h('section.all', null,
      h('a.back', { href: '/', dataset: { link: '' } }, icon('arrow-left'), 'Home'),
      h('div.section-head', null, h('h2.section-title', null, icon('book'), 'All memes'), total),
      grid, status);
    return { el, grid, status, total };
  }

  /* ---------- Article ---------- */

  // The top picture. Pages from before there was one use the cover; once the owner has
  // edited a page, no top picture means none.
  function heroOf(meme) {
    return meme.editedAt ? meme.hero || null : meme.hero || meme.cover || null;
  }

  function heroFigure(meme) {
    const hero = heroOf(meme);
    const heroUrl = hero && !hero.pending && safeUrl(hero.url);
    return h('figure.hero', null,
      h('div.hero__frame', null,
        heroUrl ? h('img.hero__backdrop', { src: heroUrl, alt: '', 'aria-hidden': 'true', referrerpolicy: 'no-referrer' }) : null,
        picture(hero, meme.title, 'hero__img'),
      ),
      hero && hero.caption ? h('figcaption', null, hero.caption) : null,
    );
  }

  function editButton(onEdit) {
    const button = h('button.edit-button', { type: 'button' }, icon('pencil'), 'Edit this page');
    button.addEventListener('click', onEdit);
    return button;
  }

  function infoRow(iconName, label, value) {
    if (!value) return null;
    return h('div.info__row', null, h('dt', null, icon(iconName), label), h('dd', null, String(value)));
  }

  function sectionId(key) {
    return 'sec-' + String(key).replace(/[^a-z0-9_-]/gi, '');
  }

  // Every section in order, as { key, heading, body | list }, summary first.
  function sectionsOf(meme) {
    const summary = { key: 'summary', heading: meme.summaryHeading || 'Summary', body: meme.summary || '' };
    if (Array.isArray(meme.summaryBlocks)) summary.blocks = meme.summaryBlocks;
    return [summary, ...(meme.sections || [])];
  }

  function hasText(section) {
    if (Array.isArray(section.blocks)) return section.blocks.length > 0;
    return section.list ? section.list.length > 0 : Boolean(String(section.body || '').trim());
  }

  // Fills one section's body. state: 'done', 'writing' (gets the cursor) or 'waiting'.
  function fillSection(el, section, state) {
    const body = el.querySelector('.sec__body');
    el.classList.toggle('sec--waiting', state === 'waiting');
    if (state === 'waiting') {
      body.replaceChildren(h('div.sec__wait', { 'aria-hidden': 'true' }, h('div.line'), h('div.line'), h('div.line')));
      return;
    }
    // Edited by the owner (public/js/editor.js): styled text, headings, lists, redactions.
    if (Array.isArray(section.blocks)) {
      body.replaceChildren(...window.MemeContent.drawBlocks(section.blocks, { listClass: 'examples' }));
      return;
    }
    const caret = state === 'writing' ? h('span.caret', { 'aria-hidden': 'true' }) : null;
    if (section.key === 'notable_examples') {
      const items = section.list || listItems(section.body);
      const list = h('ul.examples', null, items.map((item) => h('li', null, item)));
      if (caret) (list.lastElementChild || list.appendChild(h('li'))).append(caret);
      body.replaceChildren(list);
      return;
    }
    const paras = paragraphs(section.body).map((p) => h('p', null, p));
    if (caret) (paras[paras.length - 1] || paras[paras.push(h('p')) - 1]).append(caret);
    body.replaceChildren(...paras);
  }

  // Which section is being written: the last one with any text (or the first, before any).
  function states(meme, writing) {
    const all = sectionsOf(meme);
    if (!writing) return all.map(() => 'done');
    let current = 0;
    all.forEach((s, i) => { if (hasText(s)) current = i; });
    return all.map((s, i) => (i < current ? 'done' : i === current ? 'writing' : 'waiting'));
  }

  // options.onEdit: shows the owner's "Edit this page" button at the bottom.
  function article(meme, backHref, writing, options = {}) {
    const all = sectionsOf(meme).sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key));
    // Finished pages only show the sections that have something in them.
    const shown = writing ? all : all.filter(hasText);

    const sectionEls = new Map();
    const body = h('div.article__body', null, shown.map((s) => {
      const el = h('section.sec' + (s.key === 'summary' ? '.sec--summary' : ''), { id: sectionId(s.key) },
        h('h2', null, s.heading), h('div.sec__body'));
      sectionEls.set(s.key, el);
      return el;
    }));
    const status = h('p.writing.article__writing', { role: 'status' }, writing ? [dots(), 'Writing this page…'] : null);

    let heroEl = heroFigure(meme);
    let heroKey = JSON.stringify(heroOf(meme));
    const el = h('article.article', null,
      h('a.back', { href: backHref || '/', dataset: { link: '' } }, icon('arrow-left'), backHref ? 'Back to results' : 'Home'),
      heroEl,
      h('header.article__head', null,
        h('h1.article__title', null, meme.title),
        meme.aliases && meme.aliases.length
          ? h('p.article__aka', null, 'Also known as ', meme.aliases.map((a, i) => [i ? ', ' : '', h('b', null, a)]))
          : null,
        meme.tags && meme.tags.length ? h('ul.tags', { 'aria-label': 'Tags' }, meme.tags.map((t) => h('li.tag', null, t))) : null,
        writing ? status : null,
      ),
      h('div.article__layout', null,
        h('aside.info', { 'aria-label': 'At a glance' },
          h('p.info__title', null, 'At a glance'),
          h('dl', null,
            infoRow('shapes', 'Type', meme.type),
            infoRow('calendar', 'First seen', meme.year),
            infoRow('globe', 'Origin', meme.origin),
            infoRow('user', 'Creator', meme.creator),
          ),
          h('nav.toc', { 'aria-label': 'Contents' },
            h('p.info__title', null, 'Contents'),
            h('ol', null, shown.map((s) => h('li', null, h('a', { href: '#' + sectionId(s.key) }, s.heading)))),
          ),
        ),
        body,
      ),
      options.onEdit && !writing
        ? h('div.article__foot', null, editButton(options.onEdit))
        : null,
    );

    // Redraws the text from the latest copy of the page. Only touches sections that changed.
    let last = new Map();
    el.update = (next, stillWriting) => {
      // The top picture arrives once it's been checked.
      const key = JSON.stringify(heroOf(next));
      if (key !== heroKey) {
        heroKey = key;
        const fresh = heroFigure(next);
        heroEl.replaceWith(fresh);
        heroEl = fresh;
      }
      const list = sectionsOf(next);
      const st = states(next, stillWriting);
      list.forEach((s, i) => {
        const target = sectionEls.get(s.key);
        if (!target) return;
        const signature = st[i] + '|' + (s.list ? s.list.join('\n') : s.body);
        if (last.get(s.key) === signature) return;
        last.set(s.key, signature);
        fillSection(target, s, st[i]);
      });
      if (!stillWriting && status.isConnected) status.remove();
    };
    el.update(meme, writing);
    return el;
  }

  window.MemeViews = { h, icon, dots, card, skeletonCard, notice, home, allPage, article, memeHref, heroOf, picture, placeholder, safeUrl, sectionsOf, ORDER };
})();
