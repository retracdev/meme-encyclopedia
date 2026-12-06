// Talking to Gemini through Google AI Studio (env GEMINI_API_KEY, optional GEMINI_MODEL).
import { ApiError } from './http.js';

export const DEFAULT_MODEL = 'gemini-4-hydrogen';
const API = 'https://generativelanguage.googleapis.com/v1beta/models';
const TIMEOUT_MS = 60000;

// Low thinking keeps answers quick. These are short, well-defined jobs.
export const QUICK = { thinkingConfig: { thinkingLevel: 'low' } };

function modelOf(env) {
  return env.GEMINI_MODEL || DEFAULT_MODEL;
}

// What went wrong, for the owner's error message (public/js/app.js) and the logs.
// step names the part of the lookup that failed, e.g. "Research" or "Writing".
function failure(env, step, info, status = 503, code = 'lookup_unavailable') {
  const detail = { source: 'Gemini', step, model: modelOf(env), ...info };
  console.warn({ event: 'gemini_failure', ...detail });
  return new ApiError(status, code, detail);
}

// Gemini explains errors as { error: { code, status, message, details } }. A rate limit
// says how long to wait in a RetryInfo detail, like "retryDelay": "31s".
async function readError(response) {
  const text = await response.text().catch(() => '');
  let error = null;
  try {
    error = JSON.parse(text).error;
  } catch {
    // Not JSON.
  }
  const retry = error && Array.isArray(error.details)
    ? error.details.find((d) => d && typeof d.retryDelay === 'string') : null;
  return {
    httpStatus: response.status,
    status: (error && error.status) || null,
    message: String((error && error.message) || text || response.statusText || '').slice(0, 600),
    retryAfterSeconds: retry ? Math.ceil(parseFloat(retry.retryDelay)) || null : null,
  };
}

async function post(env, method, body, step) {
  if (!env.GEMINI_API_KEY) {
    throw failure(env, step, { message: 'GEMINI_API_KEY isn’t set in the Pages project.' });
  }
  let response;
  try {
    response = await fetch(`${API}/${encodeURIComponent(modelOf(env))}:${method}`, {
      method: 'POST',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify(body),
    });
  } catch (error) {
    const timedOut = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw failure(env, step, { message: timedOut ? `Gemini took longer than ${TIMEOUT_MS / 1000} seconds to answer.` : 'Couldn’t reach Gemini.' });
  }
  if (!response.ok) {
    const info = await readError(response);
    throw response.status === 429
      ? failure(env, step, info, 429, 'rate_limited')
      : failure(env, step, info);
  }
  return response;
}

export async function generate(env, body, step = 'Gemini') {
  return (await post(env, 'generateContent', body, step)).json();
}

// Google's own safety filters. Turned off for an owner override (see safetySettings);
// PROHIBITED_CONTENT, BLOCKLIST and SPII can't be turned off.
const BLOCKING = ['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY'];
const ADJUSTABLE = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT'];

export function safetySettings(override) {
  return override ? ADJUSTABLE.map((category) => ({ category, threshold: 'BLOCK_NONE' })) : undefined;
}

// Why Google blocked an answer, e.g. "Gemini safety filter: SAFETY (hate speech)", or null.
export function blocked(body) {
  const feedback = body && body.promptFeedback;
  const candidate = body && body.candidates && body.candidates[0];
  const reason = (feedback && feedback.blockReason) ||
    (candidate && BLOCKING.includes(candidate.finishReason) ? candidate.finishReason : null);
  if (!reason) return null;
  const ratings = [...((feedback && feedback.safetyRatings) || []), ...((candidate && candidate.safetyRatings) || [])]
    .filter((r) => r.blocked || r.probability === 'HIGH' || r.probability === 'MEDIUM')
    .map((r) => String(r.category || '').replace('HARM_CATEGORY_', '').replace(/_/g, ' ').toLowerCase());
  const fixed = ['PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(reason) ? ', which can’t be overridden' : '';
  return `Gemini safety filter: ${reason}${ratings.length ? ` (${[...new Set(ratings)].join(', ')})` : ''}${fixed}`;
}

export function textOf(body) {
  const parts = (body && body.candidates && body.candidates[0] && body.candidates[0].content && body.candidates[0].content.parts) || [];
  return parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('');
}

// Streams the answer's text, calling onText with each piece as it arrives.
// Resolves to { blocked } once it's finished.
export async function streamText(env, body, onText, step = 'Gemini') {
  const response = await post(env, 'streamGenerateContent?alt=sse', body, step);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let wasBlocked = null;
  const handle = (line) => {
    if (!line.startsWith('data:')) return;
    let chunk;
    try {
      chunk = JSON.parse(line.slice(5));
    } catch {
      return;
    }
    // Errors part way through arrive as an event of their own.
    if (chunk && chunk.error) {
      throw failure(env, step, {
        httpStatus: chunk.error.code || null,
        status: chunk.error.status || null,
        message: String(chunk.error.message || '').slice(0, 600),
      }, chunk.error.code === 429 ? 429 : 503, chunk.error.code === 429 ? 'rate_limited' : 'lookup_unavailable');
    }
    wasBlocked = blocked(chunk) || wasBlocked;
    const text = textOf(chunk);
    if (text) onText(text);
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        handle(buffer.slice(0, newline).trim());
        buffer = buffer.slice(newline + 1);
      }
    }
    if (buffer.trim()) handle(buffer.trim());
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw failure(env, step, { message: 'Gemini’s answer broke off part way through.' });
  }
  return { blocked: wasBlocked };
}

// Searches the web with Google Search grounding and returns a short brief with sources.
// Never throws: a failed search comes back with an error note (and its detail for the logs).
export async function webSearch(env, query, override = false) {
  try {
    const body = await generate(env, {
      contents: [{
        role: 'user',
        parts: [{
          text: `Search the web about the internet meme, viral trend or catchphrase people call "${query}". ` +
            'Write a compact factual brief: what it is, its best-known name and other names, when and where it started ' +
            '(platform, date, creator if known), how it spread, what it means and how people use it, notable examples, ' +
            'and its status today. If the search turns up nothing showing it is a meme, say so plainly. ' +
            'Mention it if the meme is sexual, hateful, extremist or graphic.',
        }],
      }],
      tools: [{ google_search: {} }],
      generationConfig: QUICK,
      safetySettings: safetySettings(override),
    }, 'Web search');
    if (blocked(body)) return { query, blocked: blocked(body) };
    const chunks = (body.candidates && body.candidates[0] && body.candidates[0].groundingMetadata &&
      body.candidates[0].groundingMetadata.groundingChunks) || [];
    return {
      query,
      brief: textOf(body).slice(0, 6000),
      sources: chunks.filter((c) => c.web).slice(0, 8).map((c) => ({ title: c.web.title || '', url: c.web.uri || '' })),
    };
  } catch (error) {
    return { query, error: 'The web search failed.', detail: error instanceof ApiError ? error.detail : null };
  }
}
