/*
 * Calls to Meme Encyclopedia's own API (functions/api).
 */
(function () {
  'use strict';

  async function request(path, options = {}) {
    const headers = options.body ? { 'Content-Type': 'application/json' } : {};
    let response;
    try {
      response = await fetch(path, { ...options, headers, cache: 'no-store' });
    } catch (error) {
      if (error && error.name === 'AbortError') throw error;
      throw Object.assign(new Error('network'), { status: 0, code: 'network' });
    }
    const body = await response.json().catch(() => null);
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
