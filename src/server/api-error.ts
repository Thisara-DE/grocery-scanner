// An error with a known status and code, thrown anywhere in a request and sent by the error
// handler in app.ts as { error: { code, message } }. It lives in its own file so route files
// (bogo-routes.ts) can throw it without importing app.ts, which imports them.

export class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
