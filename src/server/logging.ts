// What the server writes to its log about each request.

import type { FastifyRequest } from 'fastify';

/**
 * The request as it appears in the log: the method and the path, never the query string. Google
 * sends people back to /auth/google/callback?code=... with a one-time sign-in code, and logs are
 * kept and shared more widely than the pantry, so nothing after the first "?" is recorded.
 */
export function logRequest(request: FastifyRequest): { method: string; url: string } {
  const queryStart = request.url.indexOf('?');
  return {
    method: request.method,
    url: queryStart === -1 ? request.url : request.url.slice(0, queryStart),
  };
}
