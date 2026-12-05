/*
 * Meme Encyclopedia. Checks who's visiting, then either shows "Coming soon" or opens the
 * encyclopedia: home (/), search results (/search?q=) and articles (/meme/:slug).
 */
(function () {
  'use strict';

  // Only this retrac.space account gets in for now. The API checks the same thing
  // (server/auth.js), so this only decides what the page shows.
  const OWNER_USERNAME = 'retrac';
  const ACCOUNTS = 'https://accounts.retrac.space';
  const RETURN_PARAM = 'signed-in';

  const { h, card, skeletonCard, notice, home, article } = window.MemeViews;
  const api = window.MemeApi;
  const root = document.documentElement;
  const $ = (id) => document.getElementById(id);
  const view = $('view');
  const input = $('searchInput');

  let started = false;
  let rendered = null; // path + search currently on screen
  let controller = null;
  let lastResultsHref = null;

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
    root.classList.remove('is-checking');
    $('checking').hidden = true;
    if (state.status === 'authenticated' && state.username === OWNER_USERNAME) {
      start(state.username);
    } else if (!started) {
      showComingSoon(state);
    }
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
    $('soon').hidden = true;
    $('site').hidden = false;
    window.RetracWelcome.greet(username);

    document.addEventListener('click', (event) => {
      const link = event.target.closest('a[data-link]');
      if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const url = new URL(link.href, location.href);
      if (url.origin !== location.origin) return;
      event.preventDefault();
      go(url.pathname + url.search);
    });

    $('searchForm').addEventListener('submit', (event) => {
      event.preventDefault();
      const q = input.value.replace(/\s+/g, ' ').trim();
      if (!q) {
        input.focus();
        return;
      }
      go('/search?q=' + encodeURIComponent(q));
    });

    window.addEventListener('popstate', () => route());
    route();
  }

  function go(href) {
    history.pushState(null, '', href);
    route();
  }

  function route() {
    const key = location.pathname + location.search;
    if (key === rendered) return; // Only the #hash changed.
    rendered = key;
    if (controller) controller.abort();
    controller = new AbortController();
    const signal = controller.signal;
    window.scrollTo(0, 0);

    const path = location.pathname.replace(/\/+$/, '') || '/';
    const masthead = $('masthead');
    if (path.startsWith('/meme/')) {
      masthead.classList.add('masthead--compact');
      showArticle(decodeURIComponent(path.slice(6)), signal);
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

  function failed(error, signal) {
    if (signal.aborted || (error && error.name === 'AbortError')) return true;
    return false;
  }

  function errorNotice(error) {
    if (error && error.status === 403) return notice('error', 'Meme Encyclopedia is coming soon.', null);
    if (error && error.code === 'network') return notice('error', 'You seem to be offline.', 'Check your connection and try again.');
    return notice('error', 'Something went wrong on our end.', 'Please try again in a moment.');
  }

  /* Home */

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
      if (failed(error, signal)) return;
      render(home([]), errorNotice(error));
    }
  }

  /* Search */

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
    status.append(h('div.loading', { role: 'status' }, h('span.dots', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), 'Searching…'));

    let found;
    try {
      found = await api.search(query, signal);
    } catch (error) {
      if (failed(error, signal)) return;
      status.replaceChildren(errorNotice(error));
      return;
    }
    if (signal.aborted) return;
    status.replaceChildren();
    list.replaceChildren(...found.results.map(card));

    if (found.exact) return;
    if (found.lookup === 'declined') return status.append(declinedNotice());
    if (found.lookup === 'unknown') return status.append(unknownNotice(query, found.results.length));

    // No page for this one yet. Look further, and put what turns up at the top.
    const pending = skeletonCard(query);
    list.prepend(pending);
    try {
      const result = await api.lookup(query, signal);
      if (signal.aborted) return;
      if (result.status === 'article') {
        const existing = list.querySelector(`a.card[href="${CSS.escape(window.MemeViews.memeHref(result.card.slug))}"]`);
        if (existing) existing.remove();
        pending.replaceWith(card(result.card));
      } else {
        pending.remove();
        status.append(result.status === 'declined' ? declinedNotice() : unknownNotice(query, list.children.length));
      }
    } catch (error) {
      if (failed(error, signal)) return;
      pending.remove();
      if (!list.children.length) status.append(errorNotice(error));
    }
  }

  function declinedNotice() {
    return notice('declined', 'Sorry, that content is too inappropriate for us to display.', null);
  }

  function unknownNotice(query, hasResults) {
    return hasResults
      ? notice('unknown', `We couldn't find a meme called “${query}”.`, 'Maybe it’s one of these?')
      : notice('unknown', `We couldn't find a meme called “${query}”.`, 'Check the spelling, or try another name for it.');
  }

  /* Article */

  async function showArticle(slug, signal) {
    render(h('div.loading.loading--page', { role: 'status' }, h('span.dots', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), 'Opening the page…'));
    try {
      const { meme } = await api.meme(slug, signal);
      if (signal.aborted) return;
      document.title = `${meme.title} · Meme Encyclopedia`;
      input.value = '';
      render(article(meme, lastResultsHref));
      if (location.hash) {
        const target = document.getElementById(location.hash.slice(1));
        if (target) target.scrollIntoView();
      }
    } catch (error) {
      if (failed(error, signal)) return;
      render(error && error.status === 404
        ? notice('unknown', 'That page doesn’t exist.', 'Try searching for the meme instead.')
        : errorNotice(error));
    }
  }
})();
