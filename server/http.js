export class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

export function errorResponse(error) {
  if (error instanceof ApiError) return json({ error: error.code }, error.status);
  console.error({ event: 'unhandled_error', message: error && error.message });
  return json({ error: 'server_error' }, 500);
}

// Wraps a Pages Function so thrown ApiErrors become JSON responses.
export function handler(fn) {
  return async (context) => {
    try {
      return await fn(context);
    } catch (error) {
      return errorResponse(error);
    }
  };
}
