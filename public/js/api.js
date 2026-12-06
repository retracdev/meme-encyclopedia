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
      throw Object.assign(new Error(code), { status: response.status, code, detail: (body && body.detail) || null });
    }
    return body;
  }

  // POST /api/lookup answers with server-sent events. Calls onEvent with each one as it
  // arrives and resolves when the stream ends. A dropped connection becomes an error event.
  // override (owner only): look into a declined search anyway.
  async function lookup(q, onEvent, { override = false } = {}) {
    let response;
    try {
      response = await fetch('/api/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify(override ? { q, override: true } : { q }),
        cache: 'no-store',
      });
    } catch {
      onEvent({ type: 'error', code: 'network', detail: { source: 'Connection', message: 'Couldn’t reach the server.' } });
      return;
    }
    if (!response.ok || !response.body) {
      const body = await response.json().catch(() => null);
      onEvent({ type: 'error', code: (body && body.error) || 'request_failed', detail: (body && body.detail) || { source: 'Server', httpStatus: response.status, message: response.statusText || 'The lookup request failed.' } });
      return;
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    let ended = false;
    const handle = (block) => {
      const data = block.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5)).join('\n');
      if (!data.trim()) return;
      try {
        const event = JSON.parse(data);
        if (['article', 'done', 'declined', 'unknown', 'error'].includes(event.type)) ended = true;
        onEvent(event);
      } catch (error) {
        console.error(error);
      }
    };
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value.replace(/\r\n/g, '\n');
        let gap;
        while ((gap = buffer.indexOf('\n\n')) !== -1) {
          handle(buffer.slice(0, gap));
          buffer = buffer.slice(gap + 2);
        }
      }
      if (buffer.trim()) handle(buffer);
    } catch {
      // Connection dropped part way through.
    }
    if (!ended) onEvent({ type: 'error', code: 'network', detail: { source: 'Connection', message: 'The connection closed before the lookup finished.' } });
  }

  window.MemeApi = {
    search: (q, signal) => request('/api/search?q=' + encodeURIComponent(q), { signal }),
    lookup,
    recent: (signal) => request('/api/memes', { signal }),
    all: (offset, signal) => request('/api/memes?all&offset=' + offset, { signal }),
    meme: (slug, signal) => request('/api/memes/' + encodeURIComponent(slug), { signal }),
    // The owner's changes to a page (see server/edit.js).
    saveMeme: (slug, edit) => request('/api/memes/' + encodeURIComponent(slug), { method: 'PUT', body: JSON.stringify(edit) }),
    images: (q) => request('/api/images?q=' + encodeURIComponent(q)),
  };
})();
