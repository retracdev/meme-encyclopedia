// Talking to Gemini through Google AI Studio (env GEMINI_API_KEY, optional GEMINI_MODEL).
import { ApiError } from './http.js';

export const DEFAULT_MODEL = 'gemini-4-hydrogen';
const API = 'https://generativelanguage.googleapis.com/v1beta/models';
const TIMEOUT_MS = 60000;

// Low thinking keeps answers quick. These are short, well-defined jobs.
export const QUICK = { thinkingConfig: { thinkingLevel: 'low' } };

function endpoint(env, method) {
  const model = env.GEMINI_MODEL || DEFAULT_MODEL;
  return `${API}/${encodeURIComponent(model)}:${method}`;
}

async function post(env, method, body) {
  if (!env.GEMINI_API_KEY) throw new ApiError(503, 'lookup_unavailable');
  let response;
  try {
    response = await fetch(endpoint(env, method), {
      method: 'POST',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify(body),
    });
  } catch {
    console.warn({ event: 'gemini_failure', method, reason: 'fetch_failed' });
    throw new ApiError(503, 'lookup_unavailable');
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    console.warn({ event: 'gemini_failure', method, reason: 'upstream_status', status: response.status, detail: detail.slice(0, 500) });
    throw new ApiError(503, 'lookup_unavailable');
  }
  return response;
}

export async function generate(env, body) {
  return (await post(env, 'generateContent', body)).json();
}

export function blocked(body) {
  const candidate = body && body.candidates && body.candidates[0];
  return Boolean(
    (body && body.promptFeedback && body.promptFeedback.blockReason) ||
    (candidate && ['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(candidate.finishReason)),
  );
}

function textOf(body) {
  const parts = (body && body.candidates && body.candidates[0] && body.candidates[0].content && body.candidates[0].content.parts) || [];
  return parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('');
}

// Streams the answer's text, calling onText with each piece as it arrives.
// Resolves to { blocked } once it's finished.
export async function streamText(env, body, onText) {
  const response = await post(env, 'streamGenerateContent?alt=sse', body);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let wasBlocked = false;
  const handle = (line) => {
    if (!line.startsWith('data:')) return;
    let chunk;
    try {
      chunk = JSON.parse(line.slice(5));
    } catch {
      return;
    }
    if (blocked(chunk)) wasBlocked = true;
    const text = textOf(chunk);
    if (text) onText(text);
  };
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
  return { blocked: wasBlocked };
}

// Searches the web with Google Search grounding and returns a short brief with sources.
// Never throws: a failed search just comes back with an error note.
export async function webSearch(env, query) {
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
    });
    if (blocked(body)) return { query, blocked: true };
    const chunks = (body.candidates && body.candidates[0] && body.candidates[0].groundingMetadata &&
      body.candidates[0].groundingMetadata.groundingChunks) || [];
    return {
      query,
      brief: textOf(body).slice(0, 6000),
      sources: chunks.filter((c) => c.web).slice(0, 8).map((c) => ({ title: c.web.title || '', url: c.web.uri || '' })),
    };
  } catch {
    return { query, error: 'The web search failed.' };
  }
}
