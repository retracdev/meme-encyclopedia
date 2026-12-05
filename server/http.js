// detail is extra information about what went wrong (which step, what Gemini said). The
// page only shows it to the owner (public/js/app.js); everyone else gets the plain message.
export class ApiError extends Error {
  constructor(status, code, detail = null) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

// { error, detail } for any error, logging the unexpected ones.
export function describeError(error) {
  if (error instanceof ApiError) return { status: error.status, error: error.code, detail: error.detail };
  console.error({ event: 'unhandled_error', message: error && error.message, stack: error && error.stack });
  return {
    status: 500,
    error: 'server_error',
    detail: { source: 'Server', message: String((error && error.message) || error).slice(0, 600) },
  };
}

export function errorResponse(error) {
  const { status, ...body } = describeError(error);
  return json(body, status);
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
