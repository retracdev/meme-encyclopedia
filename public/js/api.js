/*
 * Calls to Meme Encyclopedia's own API (functions/api). Every call proves who is asking
 * with a short-lived retrac.space token, which is kept in memory for a minute at most.
 */
(function () {
  'use strict';

  const TOKEN_REUSE_MS = 60 * 1000;
  let cached = null;

  async function token(fresh) {
    if (!fresh && cached && cached.until > Date.now()) return cached.token;
    const { token: value } = await window.RetracAccount.fetchToken();
    cached = { token: value, until: Date.now() + TOKEN_REUSE_MS };
    return value;
  }

  async function request(path, options = {}, retried = false) {
    const headers = { Authorization: 'Bearer ' + (await token(retried)) };
    if (options.body) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetch(path, { ...options, headers, cache: 'no-store' });
    } catch (error) {
      if (error && error.name === 'AbortError') throw error;
      throw Object.assign(new Error('network'), { status: 0, code: 'network' });
    }
    const body = await response.json().catch(() => null);
    // A token can expire between being fetched and used. Try once more with a fresh one.
    if (response.status === 401 && !retried) return request(path, options, true);
    if (!response.ok) {
      const code = (body && body.error) || 'request_failed';
      throw Object.assign(new Error(code), { status: response.status, code });
    }
    return body;
  }

  window.MemeApi = {
    search: (q, signal) => request('/api/search?q=' + encodeURIComponent(q), { signal }),
    lookup: (q, signal) => request('/api/lookup', { method: 'POST', body: JSON.stringify({ q }), signal }),
    recent: (signal) => request('/api/memes', { signal }),
    meme: (slug, signal) => request('/api/memes/' + encodeURIComponent(slug), { signal }),
  };
})();
