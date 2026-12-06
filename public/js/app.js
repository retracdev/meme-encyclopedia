/*
 * Meme Encyclopedia. Checks who's visiting behind the loading screen, then either shows
 * "Coming soon" or opens the encyclopedia: home (/), every page A to Z (/all), search
 * results (/search?q=) and pages (/meme/:slug).
 */
(function () {
  'use strict';

  // Only this retrac.space account gets in for now. The username comes from the same
  // accounts session check that shows the welcome pill.
  const OWNER_USERNAME = 'retrac';
  const ACCOUNTS = 'https://accounts.retrac.space';
  const RETURN_PARAM = 'signed-in';

  const { h, dots, card, skeletonCard, notice, home, allPage, article, memeHref } = window.MemeViews;
  const api = window.MemeApi;
  const splash = window.MemeSplash;
  const $ = (id) => document.getElementById(id);
  const view = $('view');
  const input = $('searchInput');

  let started = false;
  let rendered = null; // path + search currently on screen
  let controller = null;
  let detach = null; // stops the current view following a page being written
  let lastResultsHref = null;
  let viewer = null; // the signed-in username
  let leaveGuard = null; // while editing: returns false to stay on the page

  /* ---------- Who's visiting ---------- */

  function guidedUrl() {
    const back = new URL(location.href);
    back.searchParams.set(RETURN_PARAM, '1');
    const params = new URLSearchParams({ app: 'Meme Encyclopedia', redirect: back.href });
    return `${ACCOUNTS}/guided-setup?${params}`;
  }

  function showComingSoon(state) {
    $('site').hidden = true;
    $('soon').hidden = false;
    const signIn = $('soonSignIn');
    signIn.hidden = state.status !== 'guest';
    signIn.href = guidedUrl();
    document.title = 'Meme Encyclopedia · Coming soon';
  }

  function decide(state) {
    if (state.status === 'unknown') return;
    if (state.status === 'authenticated' && state.username === OWNER_USERNAME) {
      start(state.username);
    } else if (!started) {
      showComingSoon(state);
    }
    splash.accountChecked();
  }

  // Back from the guided sign-in page: tidy the address bar.
  const here = new URL(location.href);
  if (here.searchParams.has(RETURN_PARAM)) {
    here.searchParams.delete(RETURN_PARAM);
    history.replaceState(null, '', here.pathname + here.search + here.hash);
  }

  window.RetracAccount.subscribe(decide);
  window.RetracAccount.check();
  // Signing in from another tab and coming back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !started) window.RetracAccount.check();
  });

  /* ---------- The encyclopedia ---------- */

  function start(username) {
    if (started) return;
    started = true;
    viewer = username;
    $('soon').hidden = true;
    $('site').hidden = false;
    // Not until the loading screen has gone, so the pill isn't hidden behind it.
    splash.whenDone(() => window.RetracWelcome.greet(username));

    document.addEventListener('click', (event) => {
      const link = event.target.closest('a[data-link]');
      if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const url = new URL(link.href, location.href);
      if (url.origin !== location.origin) return;
      event.preventDefault();
      if (!mayLeave()) return;
      go(url.pathname + url.search);
    });

    $('searchForm').addEventListener('submit', (event) => {
      event.preventDefault();
      const q = input.value.replace(/\s+/g, ' ').trim();
      if (!q) {
        input.focus();
        return;
      }
      if (!mayLeave()) return;
      go('/search?q=' + encodeURIComponent(q));
    });

    window.addEventListener('popstate', () => {
      // Back or forward while editing: stay put unless they're happy to lose the changes.
      if (!mayLeave()) {
        history.pushState(null, '', rendered);
        return;
      }
      route();
    });
    window.addEventListener('beforeunload', (event) => {
      if (leaveGuard && leaveGuard.isDirty()) {
        event.preventDefault();
        event.returnValue = '';
      }
    });
    route();
  }

  function mayLeave() {
    if (!leaveGuard || !leaveGuard.isDirty()) return true;
    if (!window.confirm('Leave this page? Your changes haven’t been saved.')) return false;
    leaveGuard = null;
    return true;
  }

  function go(href) {
    history.pushState(null, '', href);
    route();
  }

  function route() {
    const key = location.pathname + location.search;
    if (key === rendered) return; // Only the #hash changed.
    rendered = key;
    leaveGuard = null;
    if (controller) controller.abort();
    controller = new AbortController();
    if (detach) detach();
    detach = null;
    const signal = controller.signal;
    window.scrollTo(0, 0);

    const path = location.pathname.replace(/\/+$/, '') || '/';
    const masthead = $('masthead');
    if (path.startsWith('/meme/')) {
      masthead.classList.add('masthead--compact');
      showArticle(decodeURIComponent(path.slice(6)), signal);
    } else if (path === '/all') {
      masthead.classList.add('masthead--compact');
      showAll(signal);
    } else if (path === '/search') {
      masthead.classList.add('masthead--compact');
      showSearch(new URLSearchParams(location.search).get('q') || '', signal);
    } else {
      masthead.classList.remove('masthead--compact');
      if (path !== '/') history.replaceState(null, '', '/');
      rendered = '/';
      showHome(signal);
    }
  }

  function render(...nodes) {
    view.replaceChildren(...nodes);
  }

  function aborted(error, signal) {
    return signal.aborted || (error && error.name === 'AbortError');
  }

  // The owner also sees what actually went wrong: which step, the model, and what Gemini said.
  function errorDetails(detail) {
    if (viewer !== OWNER_USERNAME || !detail) return null;
    const rows = [
      ['Where', [detail.source, detail.step].filter(Boolean).join(' · ')],
      ['Model', detail.model],
      ['Status', [detail.httpStatus, detail.status].filter(Boolean).join(' ')],
      ['Message', detail.message],
      ['Try again in', detail.retryAfterSeconds ? `${detail.retryAfterSeconds} seconds` : null],
    ].filter(([, value]) => value);
    if (!rows.length) return null;
    return h('dl.notice__details', { 'aria-label': 'Error details' },
      rows.map(([label, value]) => [h('dt', null, label), h('dd', null, String(value))]));
  }

  function errorNotice(error) {
    const rateLimited = error && error.code === 'rate_limited';
    const el = error && error.code === 'network'
      ? notice('error', 'You seem to be offline.', 'Check your connection and try again.')
      : rateLimited
        ? notice('error', 'We’re getting a lot of searches right now.', 'Please try again in a minute.')
        : notice('error', 'Something went wrong on our end.', 'Please try again in a moment.');
    const details = errorDetails(error && error.detail);
    if (details) el.lastElementChild.append(details);
    return el;
  }

  /* ---------- Pages being looked into or written ----------
   * A lookup keeps going when you leave the results, so you can open a page while it's
   * still being written, go back, and come back again. Each one is shared by every view
   * that wants it, and forgotten once it's finished (by then it's saved).
   */
  const lookups = new Map(); // query key -> lookup
  const writingBySlug = new Map(); // slug -> lookup

  function queryKey(q) {
    return q.toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function appendText(meme, key, text) {
    if (key === 'summary') {
      meme.summary = (meme.summary || '') + text;
      return;
    }
    const section = (meme.sections || []).find((s) => s.key === key);
    if (section) section.body = (section.body || '') + text;
  }

  // override (owner only): look into a declined search anyway.
  function startLookup(query, { override = false } = {}) {
    const key = queryKey(query);
    if (lookups.has(key)) return lookups.get(key);
    const lookup = {
      query,
      status: 'working', // working | writing | article | declined | unknown | error
      meme: null,
      card: null,
      error: null,
      reason: null, // why it was declined, for the owner
      listeners: new Set(),
      subscribe(fn) {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
      },
    };
    lookups.set(key, lookup);

    // Text arrives in many small pieces. Views redraw at most once a frame.
    let queued = false;
    const notify = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        lookup.listeners.forEach((fn) => fn(lookup));
      });
    };
    const finish = () => {
      lookups.delete(key);
      if (lookup.meme) setTimeout(() => writingBySlug.delete(lookup.meme.slug), 0);
    };

    api.lookup(query, (event) => {
      switch (event.type) {
        case 'start':
          lookup.status = 'writing';
          lookup.meme = event.meme;
          lookup.card = event.card;
          writingBySlug.set(event.meme.slug, lookup);
          break;
        case 'delta':
          if (!lookup.meme) return;
          appendText(lookup.meme, event.key, event.text);
          if (event.key === 'summary') lookup.card.summary = lookup.meme.summary;
          break;
        case 'images':
          // The pictures, once they've been checked. null means none passed.
          if (!lookup.meme) return;
          lookup.meme.cover = event.cover || null;
          lookup.meme.hero = event.hero || null;
          lookup.card.cover = event.cover || null;
          break;
        case 'article':
        case 'done':
          lookup.status = 'article';
          lookup.meme = event.meme;
          lookup.card = event.card;
          finish();
          break;
        case 'declined':
          lookup.status = 'declined';
          lookup.reason = event.reason || null;
          finish();
          break;
        case 'unknown':
          lookup.status = event.type;
          finish();
          break;
        case 'error':
          lookup.status = 'error';
          lookup.error = { code: event.code, detail: event.detail || null };
          finish();
          break;
        default:
          return;
      }
      notify();
    }, { override });
    return lookup;
  }

  /* ---------- Home ---------- */

  async function showHome(signal) {
    document.title = 'Meme Encyclopedia · retrac.space';
    input.value = '';
    render(home(null));
    try {
      const { memes, total } = await api.recent(signal);
      if (signal.aborted) return;
      render(home(memes));
      const counter = $('count');
      counter.hidden = !total;
      counter.textContent = total === 1 ? '1 meme explained' : `${total.toLocaleString()} memes explained`;
    } catch (error) {
      if (aborted(error, signal)) return;
      render(home([]), errorNotice(error));
    }
  }

  /* ---------- All pages ---------- */

  // Every article A to Z. The next batch loads as the bottom of the list comes into view.
  function showAll(signal) {
    document.title = 'All memes · Meme Encyclopedia';
    input.value = '';
    const page = allPage();
    render(page.el);
    let next = 0;
    let loading = false;
    const sentinel = h('div.all__sentinel', { 'aria-hidden': 'true' });
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) more();
    }, { rootMargin: '600px 0px' });
    signal.addEventListener('abort', () => observer.disconnect());

    async function more() {
      if (loading || next === null || signal.aborted) return;
      loading = true;
      const ghosts = [0, 1, 2].map(() => h('div.card.card--ghost', null, h('div.card__media', null, h('div.shimmer'))));
      page.grid.append(...ghosts);
      page.status.replaceChildren();
      try {
        const found = await api.all(next, signal);
        if (signal.aborted) return;
        ghosts.forEach((g) => g.remove());
        page.grid.append(...found.memes.map((m) => card(m)));
        page.total.textContent = found.total === 1 ? '1 meme' : `${found.total.toLocaleString()} memes`;
        next = found.next;
        if (next === null) {
          observer.disconnect();
          sentinel.remove();
          if (!page.grid.children.length) page.status.append(h('p.empty', null, 'The shelves are empty. Search for any meme to add the first page.'));
        }
      } catch (error) {
        if (aborted(error, signal)) return;
        ghosts.forEach((g) => g.remove());
        const retry = h('button.notice__action', { type: 'button' }, 'Try again');
        retry.addEventListener('click', more);
        page.status.append(errorNotice(error), retry);
        return; // Wait for "Try again" rather than retrying on its own.
      } finally {
        loading = false;
      }
      // Still at the bottom (a tall screen, or a short batch): keep going.
      if (next !== null && !signal.aborted && sentinel.isConnected && sentinel.getBoundingClientRect().top < window.innerHeight + 600) more();
    }

    page.el.append(sentinel);
    observer.observe(sentinel);
    more();
  }

  /* ---------- Search ---------- */

  // The owner also sees why it was declined, and can have it looked into anyway.
  function declinedNotice(reason, onOverride) {
    const el = notice('declined', 'Sorry, that content is too inappropriate for us to display.', null);
    if (viewer !== OWNER_USERNAME) return el;
    const body = el.lastElementChild;
    body.append(h('dl.notice__details', { 'aria-label': 'Why it was declined' },
      h('dt', null, 'Reason'), h('dd', null, reason || 'No reason was recorded.')));
    if (onOverride) {
      const button = h('button.notice__action', { type: 'button' }, 'Override and look it up anyway');
      button.addEventListener('click', () => {
        button.disabled = true;
        onOverride();
      });
      body.append(button);
    }
    return el;
  }

  function unknownNotice(query, hasResults) {
    return hasResults
      ? notice('unknown', `“${query}” isn’t a meme on its own.`, 'Maybe you meant one of these?')
      : notice('unknown', 'That’s not a known meme.', `We couldn’t find a meme called “${query}”. Check the spelling, or try another name for it.`);
  }

  async function showSearch(query, signal) {
    query = query.replace(/\s+/g, ' ').trim().slice(0, 100);
    if (!query) return go('/');
    lastResultsHref = '/search?q=' + encodeURIComponent(query);
    input.value = query;
    document.title = `${query} · Meme Encyclopedia`;

    const heading = h('h2.results__title', null, 'Results for ', h('b', null, '“' + query + '”'));
    const list = h('div.results');
    const status = h('div.results__status');
    render(h('section', null, heading, status, list));
    status.append(h('div.loading', { role: 'status' }, dots(), 'Searching…'));

    let found;
    try {
      found = await api.search(query, signal);
    } catch (error) {
      if (aborted(error, signal)) return;
      status.replaceChildren(errorNotice(error));
      return;
    }
    if (signal.aborted) return;
    status.replaceChildren();
    list.replaceChildren(...found.results.map((m) => card(m)));

    if (found.exact) return;
    if (found.lookup === 'unknown') return status.append(unknownNotice(query, found.results.length > 0));
    if (found.lookup === 'declined') {
      status.append(declinedNotice(found.lookupNote, () => lookFurther(true)));
      return;
    }
    lookFurther(false);

    // No page for this yet. Look further, and put what turns up at the top.
    function lookFurther(override) {
      if (signal.aborted) return;
      if (detach) detach();
      status.replaceChildren();
      const lookup = startLookup(query, { override });
      const pending = skeletonCard(query);
      list.prepend(pending);
      let shown = null; // the card for the new page, once there is one

      const draw = () => {
        if (lookup.card && !shown) {
          // Drop the plain result for the same page, if the search had found it too.
          const twin = list.querySelector(`a.card[href="${CSS.escape(memeHref(lookup.card.slug))}"]`);
          if (twin) twin.remove();
          shown = card(lookup.card, { writing: lookup.status === 'writing' });
          pending.replaceWith(shown);
        } else if (shown) {
          shown.update(lookup.card, lookup.status === 'writing');
        }
        if (lookup.status === 'declined' || lookup.status === 'unknown' || lookup.status === 'error') {
          pending.remove();
          const others = list.children.length > 0;
          if (lookup.status === 'declined') {
            // Declined part way through writing: that page won't be saved.
            if (shown) shown.remove();
            status.replaceChildren(declinedNotice(lookup.reason, override ? null : () => lookFurther(true)));
          } else if (lookup.status === 'unknown') status.replaceChildren(unknownNotice(query, others));
          else {
            if (shown) shown.update(lookup.card, false);
            // Everyone sees the error when there's nothing else to show; the owner always does.
            if ((!shown && !others) || viewer === OWNER_USERNAME) status.replaceChildren(errorNotice(lookup.error));
          }
        }
      };
      detach = lookup.subscribe(draw);
      draw();
    }
  }

  /* ---------- Article ---------- */

  function followWriting(lookup, signal) {
    const meme = lookup.meme;
    document.title = `${meme.title} · Meme Encyclopedia`;
    input.value = '';
    const el = article(meme, lastResultsHref, true);
    render(el);
    detach = lookup.subscribe(() => {
      if (signal.aborted) return;
      if (lookup.status === 'error') {
        el.update(lookup.meme, false);
        const failed = notice('error', 'This page couldn’t be finished.', 'Please search for it again in a moment.');
        const details = errorDetails(lookup.error && lookup.error.detail);
        if (details) failed.lastElementChild.append(details);
        view.append(failed);
        return;
      }
      if (lookup.status === 'declined') {
        render(declinedNotice(lookup.reason, null));
        return;
      }
      if (lookup.status === 'article') {
        // Finished: draw the saved version, keeping your place on the page.
        const y = window.scrollY;
        showSaved(lookup.meme);
        window.scrollTo(0, y);
        return;
      }
      el.update(lookup.meme, true);
    });
  }

  // A saved page, with the owner's "Edit this page" button.
  function showSaved(meme) {
    document.title = `${meme.title} · Meme Encyclopedia`;
    input.value = '';
    render(article(meme, lastResultsHref, false, {
      onEdit: viewer === OWNER_USERNAME ? () => editPage(meme) : null,
    }));
  }

  /* ---------- Editing (owner only) ---------- */

  function editPage(meme) {
    const signal = controller.signal;
    const el = window.MemeEditor.editor(meme, {
      findImages: (q) => api.images(q),
      errorNotice,
      onCancel: () => {
        leaveGuard = null;
        showSaved(meme);
        window.scrollTo(0, 0);
      },
      onSave: async (edit) => {
        const { meme: saved } = await api.saveMeme(meme.slug, edit);
        if (signal.aborted) return;
        leaveGuard = null;
        showSaved(saved);
        window.scrollTo(0, 0);
      },
    });
    document.title = `Editing ${meme.title} · Meme Encyclopedia`;
    render(el);
    leaveGuard = el;
    window.scrollTo(0, 0);
  }

  async function showArticle(slug, signal) {
    const writing = writingBySlug.get(slug);
    if (writing && writing.status === 'writing') return followWriting(writing, signal);

    render(h('div.loading.loading--page', { role: 'status' }, dots(), 'Opening the page…'));
    try {
      const { meme } = await api.meme(slug, signal);
      if (signal.aborted) return;
      showSaved(meme);
      if (location.hash) {
        const target = document.getElementById(location.hash.slice(1));
        if (target) target.scrollIntoView();
      }
    } catch (error) {
      if (aborted(error, signal)) return;
      render(error && error.status === 404
        ? notice('unknown', 'That page doesn’t exist.', 'Try searching for the meme instead.')
        : errorNotice(error));
    }
  }
})();
