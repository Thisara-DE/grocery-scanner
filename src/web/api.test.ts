import { beforeEach, describe, expect, it, vi } from 'vitest';
import { consumeCommand, stk } from '../domain/test-helpers';
import {
  addWish,
  ApiError,
  changeBogoItem,
  dismissWishlistNotice,
  finishBogoReading,
  getBogo,
  getHealth,
  getPantry,
  getSession,
  getWishlist,
  lookupBarcode,
  postOperation,
  removeBogoItem,
  removeWish,
  sendBogoPage,
  setAccessLostHandler,
  signOut,
  startBogoReading,
} from './api';
import { jsonResponse, snapshotFrom } from './test-snapshot';

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  // The handler is module state, so one test's handler must not reach the next test.
  setAccessLostHandler(null);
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
    fetchMock.mockResolvedValue(
      jsonResponse({ status: 'ok', demo: true, googleSignIn: false, release: null }),
    );

    await expect(getHealth()).resolves.toEqual({
      status: 'ok',
      demo: true,
      googleSignIn: false,
      release: null,
    });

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

describe('the access-lost handler', () => {
  it.each(['not_signed_in', 'not_in_household'] as const)(
    'calls the access-lost handler for %s and still rejects',
    async (code) => {
      const handler = vi.fn();
      setAccessLostHandler(handler);
      fetchMock.mockResolvedValue(jsonResponse({ error: { code, message: 'no' } }, 401));

      const error = await rejection(getPantry());

      expect(error.code).toBe(code);
      expect(handler).toHaveBeenCalledExactlyOnceWith(code);
    },
  );

  it('does not call it for other codes', async () => {
    const handler = vi.fn();
    setAccessLostHandler(handler);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ error: { code: 'internal_error', message: '' } }, 500),
    );
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await rejection(getPantry());
    await rejection(getPantry());

    expect(handler).not.toHaveBeenCalled();
  });

  it('still rejects when no handler is set', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ error: { code: 'not_signed_in', message: 'no' } }, 401),
    );

    expect((await rejection(getPantry())).code).toBe('not_signed_in');
  });
});

describe('getSession', () => {
  it('returns the body of /api/session', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ email: 'a@example.com', canSignOut: true }));

    await expect(getSession()).resolves.toEqual({ email: 'a@example.com', canSignOut: true });

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/session');
  });
});

describe('signOut', () => {
  it('posts to /auth/signout with the same-origin cookie', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ status: 'signed_out' }));

    await expect(signOut()).resolves.toBe(true);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/auth/signout');
    expect(init?.method).toBe('POST');
    expect(init?.credentials).toBe('same-origin');
  });

  it('resolves false, and does not reject, when the request fails', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    await expect(signOut()).resolves.toBe(false);
  });

  it('resolves false when the server answers with an error', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: { code: 'boom', message: 'no' } }, 500));

    await expect(signOut()).resolves.toBe(false);
  });

  it('never calls the access-lost handler', async () => {
    const handler = vi.fn();
    setAccessLostHandler(handler);
    fetchMock.mockResolvedValue(
      jsonResponse({ error: { code: 'not_in_household', message: 'no' } }, 403),
    );

    await expect(signOut()).resolves.toBe(false);

    expect(handler).not.toHaveBeenCalled();
  });
});

describe('the BOGO calls', () => {
  const state = { uploads: 'on', ad: null };
  const summary = {
    readingId: 'rd_1',
    pagesRead: [],
    itemCount: 0,
    validFrom: null,
    validTo: null,
    storeName: null,
  };

  it('getBogo reads /api/bogo with the same-origin cookie', async () => {
    fetchMock.mockResolvedValue(jsonResponse(state));

    await expect(getBogo()).resolves.toEqual(state);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/bogo');
    expect(init?.credentials).toBe('same-origin');
    expect(init?.method ?? 'GET').toBe('GET');
  });

  it('startBogoReading posts with no body and no Content-Type (the server refuses an empty JSON body)', async () => {
    fetchMock.mockResolvedValue(jsonResponse(summary));

    await expect(startBogoReading()).resolves.toEqual(summary);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/bogo/readings');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).has('Content-Type')).toBe(false);
  });

  it('sendBogoPage puts the picture itself as the body, typed as a JPEG', async () => {
    fetchMock.mockResolvedValue(jsonResponse(summary));
    const jpeg = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });

    await sendBogoPage('rd 1', 7, jpeg);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/bogo/readings/rd%201/pages/7');
    expect(init?.method).toBe('PUT');
    expect(init?.body).toBe(jpeg);
    expect(new Headers(init?.headers).get('Content-Type')).toBe('image/jpeg');
  });

  it('sendBogoPage hands an abort signal to fetch, and an abort reads as network_error', async () => {
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          ),
        ),
    );
    const controller = new AbortController();

    const failure = rejection(sendBogoPage('rd_1', 1, new Blob(['x']), controller.signal));
    controller.abort();

    expect((await failure).code).toBe('network_error');
  });

  it('finishBogoReading posts the details as JSON', async () => {
    fetchMock.mockResolvedValue(jsonResponse(state));
    const details = { validFrom: '2026-12-09', validTo: '2026-12-15', storeName: 'Coweta' };

    await finishBogoReading('rd_1', details);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/bogo/readings/rd_1/finish');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual(details);
  });

  it('changeBogoItem posts the ad id and the change', async () => {
    fetchMock.mockResolvedValue(jsonResponse(state));

    await changeBogoItem('itm_1', { adId: 'ad_1', toBuy: true });

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/bogo/items/itm_1');
    expect(JSON.parse(String(init?.body))).toEqual({ adId: 'ad_1', toBuy: true });
  });

  it("removeBogoItem posts the ad id to the item's remove address", async () => {
    fetchMock.mockResolvedValue(jsonResponse(state));

    await removeBogoItem('itm_1', 'ad_1');

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/bogo/items/itm_1/remove');
    expect(JSON.parse(String(init?.body))).toEqual({ adId: 'ad_1' });
  });

  it('rejects with the code the server sent, for example ad_replaced', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ error: { code: 'ad_replaced', message: 'The weekly ad was replaced' } }, 409),
    );

    expect((await rejection(changeBogoItem('itm_1', { adId: 'ad_1', toBuy: true }))).code).toBe(
      'ad_replaced',
    );
  });
});

describe('the wishlist calls', () => {
  const state = { available: true, checking: 'on', wishlist: { wishes: [] } };

  it('getWishlist reads /api/wishlist with the same-origin cookie', async () => {
    fetchMock.mockResolvedValue(jsonResponse(state));

    await expect(getWishlist()).resolves.toEqual(state);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/wishlist');
    expect(init?.credentials).toBe('same-origin');
    expect(init?.method ?? 'GET').toBe('GET');
  });

  it('addWish posts the text as JSON', async () => {
    fetchMock.mockResolvedValue(jsonResponse(state));

    await expect(addWish('Greek yogurt')).resolves.toEqual(state);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/wishlist/wishes');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual({ text: 'Greek yogurt' });
  });

  it("removeWish posts to the wish's remove address, with the id encoded", async () => {
    fetchMock.mockResolvedValue(jsonResponse(state));

    await removeWish('wsh 1/2');

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/wishlist/wishes/wsh%201%2F2/remove');
    expect(init?.method).toBe('POST');
  });

  it('dismissWishlistNotice posts to the notice address', async () => {
    fetchMock.mockResolvedValue(jsonResponse(state));

    await expect(dismissWishlistNotice()).resolves.toEqual(state);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/wishlist/notice/dismiss');
    expect(init?.method).toBe('POST');
  });

  it('rejects with the code the server sent, for example duplicate_wish', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { error: { code: 'duplicate_wish', message: 'That is already on the wishlist' } },
        409,
      ),
    );

    expect((await rejection(addWish('Greek yogurt'))).code).toBe('duplicate_wish');
  });
});
