import { beforeEach, describe, expect, it, vi } from 'vitest';
import { consumeCommand, stk } from '../domain/test-helpers';
import { ApiError, getHealth, getPantry, lookupBarcode, postOperation } from './api';
import { jsonResponse, snapshotFrom } from './test-snapshot';

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

/** The error `promise` rejects with, so a test can look at its fields. */
async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error('Expected the promise to reject');
}

describe('postOperation', () => {
  it('turns a 422 rule error body into an ApiError with that code', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { error: { code: 'insufficient_stock', message: 'Only 1 left, <b>not</b> 5' } },
        422,
      ),
    );

    const error = await rejection(postOperation(consumeCommand(2, stk(1), 5)));

    expect(error.code).toBe('insufficient_stock');
    expect(error.message).toBe('Only 1 left, <b>not</b> 5');
  });

  it('turns a failed fetch into network_error', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const error = await rejection(postOperation(consumeCommand(2, stk(1), 1)));

    expect(error.code).toBe('network_error');
  });

  it('sends the command as JSON with the same-origin cookie, and returns the body as it is', async () => {
    const result = { operationId: 'op-1', replayed: false, snapshot: snapshotFrom([]) };
    fetchMock.mockResolvedValue(jsonResponse(result));
    const command = consumeCommand(2, stk(1), 1);

    await expect(postOperation(command)).resolves.toEqual(result);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/operations');
    expect(init?.method).toBe('POST');
    expect(init?.credentials).toBe('same-origin');
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual(command);
  });
});

describe('error responses that are not in the API shape', () => {
  it.each([
    ['an HTML page', new Response('<h1>Bad gateway</h1>', { status: 502 })],
    ['an empty body', new Response(null, { status: 500 })],
    ['JSON without an error', jsonResponse({ message: 'nope' }, 500)],
    ['an error with no code', jsonResponse({ error: { message: 'nope' } }, 500)],
    ['an error whose code is not text', jsonResponse({ error: { code: 7, message: 'x' } }, 500)],
  ])('maps %s to unexpected_response', async (_name, response) => {
    fetchMock.mockResolvedValue(response);

    expect((await rejection(getPantry())).code).toBe('unexpected_response');
  });

  it('maps a 200 whose body is not JSON to unexpected_response', async () => {
    fetchMock.mockResolvedValue(new Response('not json', { status: 200 }));

    expect((await rejection(getPantry())).code).toBe('unexpected_response');
  });
});

describe('getHealth', () => {
  it('reads /api/health and returns whether the data is demo data', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ status: 'ok', demo: true }));

    await expect(getHealth()).resolves.toEqual({ status: 'ok', demo: true });

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/health');
  });
});

describe('getPantry', () => {
  it('reads /api/pantry with the same-origin cookie', async () => {
    const snapshot = snapshotFrom([]);
    fetchMock.mockResolvedValue(jsonResponse(snapshot));

    await expect(getPantry()).resolves.toEqual(snapshot);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/pantry');
    expect(init?.credentials).toBe('same-origin');
    expect(init?.method ?? 'GET').toBe('GET');
  });

  it('reports a sign-in problem with the code the server sent', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ error: { code: 'not_signed_in', message: 'Sign in to use the pantry' } }, 401),
    );

    expect((await rejection(getPantry())).code).toBe('not_signed_in');
  });
});

describe('lookupBarcode', () => {
  it('posts the scan exactly as received', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ status: 'not_found' }));

    await lookupBarcode(' 036000291452 ');

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/lookup');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ raw: ' 036000291452 ' });
  });
});
