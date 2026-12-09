import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { logRequest } from './logging';

/** The serializer only reads these two fields, so a full Fastify request is not needed. */
function request(method: string, url: string): FastifyRequest {
  return { method, url } as FastifyRequest;
}

describe('logRequest', () => {
  it('drops the query string, which carries the one-time Google sign-in code', () => {
    expect(logRequest(request('GET', '/auth/google/callback?code=abc&state=xyz'))).toEqual({
      method: 'GET',
      url: '/auth/google/callback',
    });
  });

  it('leaves a URL without a query as it is', () => {
    expect(logRequest(request('POST', '/api/pantry'))).toEqual({
      method: 'POST',
      url: '/api/pantry',
    });
  });

  it('cuts at the first question mark, even when the query contains another', () => {
    expect(logRequest(request('GET', '/search?q=a?b')).url).toBe('/search');
  });

  it('keeps a bare path when the query is empty', () => {
    expect(logRequest(request('GET', '/api/health?')).url).toBe('/api/health');
  });
});
