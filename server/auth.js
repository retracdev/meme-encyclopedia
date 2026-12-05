// Who is asking. Meme Encyclopedia is only open to its owner for now; everyone else sees
// "Coming soon" on the page, and the API refuses them too so nobody can run up the bill by
// calling it directly.
//
// Tokens come from accounts.retrac.space/api/auth/token (see public/js/account.js) and are
// checked with accounts through the same internal bridge retrac.space-api uses.
import { ApiError } from './http.js';

export const OWNER_USERNAME = 'retrac';

const SESSION_URL = 'https://accounts.retrac.space/api/internal/games/session';
const CACHE_MS = 5 * 60 * 1000;
const CACHE_MAX = 200;
const verified = new Map(); // token -> { username, until }

async function lookUp(token, env) {
  if (!env.ACCOUNTS_API_KEY || env.ACCOUNTS_API_KEY.length < 32) {
    console.warn({ event: 'accounts_bridge_failure', reason: 'configuration' });
    throw new ApiError(503, 'accounts_unavailable');
  }
  let response;
  try {
    response = await fetch(SESSION_URL, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
      headers: {
        'Content-Type': 'application/json',
        'X-Space-Api-Key': env.ACCOUNTS_API_KEY,
        Authorization: `Bearer ${token}`,
      },
      body: '{}',
    });
  } catch (error) {
    console.warn({ event: 'accounts_bridge_failure', reason: 'fetch_failed' });
    throw new ApiError(503, 'accounts_unavailable');
  }
  if (response.status === 401) throw new ApiError(401, 'invalid_session');
  if (!response.ok) {
    console.warn({ event: 'accounts_bridge_failure', reason: 'upstream_status', upstreamStatus: response.status });
    throw new ApiError(503, 'accounts_unavailable');
  }
  const body = await response.json().catch(() => null);
  return body && typeof body.username === 'string' ? body.username : null;
}

export async function requireOwner(request, env) {
  const match = /^Bearer ([^\s]{1,8192})$/.exec(request.headers.get('Authorization') || '');
  if (!match) throw new ApiError(401, 'authentication_required');
  const token = match[1];

  let entry = verified.get(token);
  if (!entry || entry.until < Date.now()) {
    const username = await lookUp(token, env);
    entry = { username, until: Date.now() + CACHE_MS };
    if (verified.size >= CACHE_MAX) verified.delete(verified.keys().next().value);
    verified.set(token, entry);
  }
  if (entry.username !== OWNER_USERNAME) throw new ApiError(403, 'coming_soon');
  return entry.username;
}
