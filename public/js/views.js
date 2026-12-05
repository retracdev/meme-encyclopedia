/*
 * Builds the pieces of each page. Everything from the API is set as text, never as HTML.
 */
(function () {
  'use strict';

  // h('p.note', { href }, 'text', child, ...) -> element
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
    for (const child of children.flat()) {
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
    const url = image && safeUrl(image.url);
    if (!url) return placeholder(title, className === 'card__img' ? 'card' : 'hero');
    const img = h('img.' + className, {
      src: url, alt: image.alt || title, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer',
    });
    img.addEventListener('error', () => img.replaceWith(placeholder(title, className === 'card__img' ? 'card' : 'hero')), { once: true });
    return img;
  }

  function card(meme) {
    const meta = [meme.type, meme.year].filter(Boolean).join(' · ');
    return h('a.card', { href: memeHref(meme.slug), dataset: { link: '' } },
      h('div.card__media', null, picture(meme.cover, meme.title, 'card__img')),
      h('div.card__body', null,
        h('h3.card__title', null, meme.title),
        meta ? h('p.card__meta', null, meta) : null,
        meme.matchedAlias ? h('p.card__alias', null, icon('tag'), 'Also known as ', h('b', null, meme.matchedAlias)) : null,
        h('p.card__summary', null, meme.summary),
        meme.tags && meme.tags.length
          ? h('ul.tags', { 'aria-label': 'Tags' }, meme.tags.slice(0, 5).map((t) => h('li.tag', null, t)))
          : null,
      ),
    );
  }

  function skeletonCard(query) {
    return h('div.card.card--pending', { role: 'status' },
      h('div.card__media', null, h('div.shimmer')),
      h('div.card__body', null,
        h('p.card__pending', null, h('span.dots', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
          'Digging through the archives for ', h('b', null, '“' + query + '”'), '…'),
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

  const SUGGESTIONS = ['Distracted Boyfriend', 'This Is Fine', 'Doge', 'Rickroll', 'Hide the Pain Harold', 'Woman Yelling at a Cat'];

  function home(recent, total) {
    const wrap = h('div.home');
    wrap.append(h('div.suggest', null,
      h('span.suggest__label', null, 'Try'),
      SUGGESTIONS.map((s) => h('a.chip', { href: '/search?q=' + encodeURIComponent(s), dataset: { link: '' } }, s)),
    ));
    wrap.append(h('h2.section-title', null, icon('book'), 'Recently added'));
    if (recent && recent.length) {
      wrap.append(h('div.grid', null, recent.map(card)));
    } else if (recent) {
      wrap.append(h('p.empty', null, 'The shelves are empty. Search for any meme to add the first page.'));
    } else {
      wrap.append(h('div.grid', null, [0, 1, 2].map(() => h('div.card.card--ghost', null, h('div.card__media', null, h('div.shimmer'))))));
    }
    return wrap;
  }

  function infoRow(iconName, label, value) {
    if (!value) return null;
    return h('div.info__row', null, h('dt', null, icon(iconName), label), h('dd', null, String(value)));
  }

  function paragraphs(text) {
    return String(text || '').split(/\n{2,}/).filter(Boolean).map((p) => h('p', null, p));
  }

  function article(meme, backHref) {
    const hero = meme.hero || meme.cover;
    const heroUrl = hero && safeUrl(hero.url);
    const sections = (meme.sections || []).filter((s) => (s.list && s.list.length) || s.body);
    const id = (key) => 'sec-' + String(key).replace(/[^a-z0-9_-]/gi, '');

    return h('article.article', null,
      h('a.back', { href: backHref || '/', dataset: { link: '' } }, icon('arrow-left'), backHref ? 'Back to results' : 'Home'),
      h('figure.hero', null,
        h('div.hero__frame', null,
          heroUrl ? h('img.hero__backdrop', { src: heroUrl, alt: '', 'aria-hidden': 'true', referrerpolicy: 'no-referrer' }) : null,
          picture(hero, meme.title, 'hero__img'),
        ),
        hero && hero.caption ? h('figcaption', null, hero.caption) : null,
      ),
      h('header.article__head', null,
        h('h1.article__title', null, meme.title),
        meme.aliases && meme.aliases.length
          ? h('p.article__aka', null, 'Also known as ', meme.aliases.map((a, i) => [i ? ', ' : '', h('b', null, a)]))
          : null,
        meme.tags && meme.tags.length ? h('ul.tags', { 'aria-label': 'Tags' }, meme.tags.map((t) => h('li.tag', null, t))) : null,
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
            h('ol', null,
              h('li', null, h('a', { href: '#sec-summary' }, 'Summary')),
              sections.map((s) => h('li', null, h('a', { href: '#' + id(s.key) }, s.heading))),
            ),
          ),
        ),
        h('div.article__body', null,
          h('section.sec.sec--summary', { id: 'sec-summary' }, h('h2', null, 'Summary'), paragraphs(meme.summary)),
          sections.map((s) => h('section.sec', { id: id(s.key) },
            h('h2', null, s.heading),
            s.list ? h('ul.examples', null, s.list.map((item) => h('li', null, item))) : paragraphs(s.body),
          )),
        ),
      ),
    );
  }

  window.MemeViews = { h, icon, card, skeletonCard, notice, home, article, memeHref };
})();
