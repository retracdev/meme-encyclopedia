/*
 * The visitor's retrac.space account, using the same flow as Toptext and Simple Soundboard.
 *
 * The sign-in cookie belongs to accounts.retrac.space and is never readable here. This
 * asks that site who is signed in (the same check that shows the welcome pill). Nothing here
 * keeps a credential.
 */
(function () {
  'use strict';

  const ACCOUNTS = 'https://accounts.retrac.space';
  const SESSION_TIMEOUT_MS = 5000;

  /*
   * status is one of:
   *   unknown        nothing has been checked yet
   *   authenticated  signed in, with { username }
   *   incomplete     signed in, but the account has no username yet
   *   action         signed in, but the account needs something sorted out first, with
   *                  { reason, url }. Account features stay off until it is.
   *   guest          not signed in
   *   error          the check failed, so we can't tell
   */
  let state = { status: 'unknown' };
  let inFlight = null;
  const listeners = new Set();

  function publish(next) {
    state = next;
    listeners.forEach((listener) => listener(state));
    return state;
  }

  // The link is opened in a new tab, so it has to be an ordinary https page.
  function safeUrl(value) {
    if (typeof value !== 'string') return null;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' ? url.href : null;
    } catch (error) {
      return null;
    }
  }

  function readSession(session) {
    if (session === null) return { status: 'guest' };
    // Accounts only ever tells other websites the username, not the user's id or anything
    // else, so that's all this can rely on: { user: { username } }.
    const user = session && session.user;
    if (!user) return null;
    const action = session.actionRequired;
    if (action && action.required === true) {
      return {
        status: 'action',
        reason: typeof action.reason === 'string' ? action.reason : null,
        url: safeUrl(action.url),
      };
    }
    const username = user.username;
    return typeof username === 'string' && username.trim()
      ? { status: 'authenticated', username }
      : { status: 'incomplete' };
  }

  async function requestSession() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), SESSION_TIMEOUT_MS);
    try {
      const response = await fetch(ACCOUNTS + '/api/auth/get-session', {
        method: 'GET', credentials: 'include', cache: 'no-store', signal: controller.signal,
      });
      if (!response.ok) throw new Error('Session unavailable');
      const next = readSession(await response.json());
      if (!next) throw new Error('Unexpected session');
      return publish(next);
    } catch (error) {
      // A failed recheck isn't a sign-out. Anyone signed in stays that way until a real
      // answer says otherwise. It doesn't clear an account that needs action either.
      return state.status === 'authenticated' || state.status === 'action'
        ? state : publish({ status: 'error' });
    } finally {
      clearTimeout(timeout);
    }
  }

  // Everyone asking at the same moment shares one request.
  function check() {
    if (!inFlight) {
      inFlight = requestSession().finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  }

  window.RetracAccount = {
    getState: () => state,
    check,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
})();
