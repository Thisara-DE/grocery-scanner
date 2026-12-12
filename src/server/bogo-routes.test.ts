import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newAd, type BogoAd, type FoundItem } from '../domain/bogo';
import { NOW } from '../domain/test-helpers';
import { buildApp } from './app';
import { devAuthenticator, type Authenticator } from './auth';
import {
  BogoCallFailedError,
  BogoUnavailableError,
  type PageContext,
  type PageReader,
  type PageReading,
} from './bogo-reader';
import { BogoReadings, ReadingError, type ReadingErrorCode } from './bogo-readings';
import type { BogoState } from './bogo-routes';
import { BogoService } from './bogo-service';
import { MemoryBogoStore } from './bogo-store';
import { notAttemptedLookup } from './lookup';
import { PantryService } from './service';
import { MemoryStore } from './store';
import { WishlistService } from './wishlist-service';
import { MemoryWishlistStore } from './wishlist-store';

const HOUSEHOLD = 'household@example.com';
const MB = 1024 * 1024;
const JPEG_MARKER = Buffer.from([0xff, 0xd8, 0xff]);
const DETAILS = { validFrom: '2026-12-09', validTo: '2026-12-15', storeName: 'Coweta Crossroads' };

/** A body that starts like a JPEG file, `size` bytes long. */
function jpeg(size = 100, fill = 0): Buffer {
  return Buffer.concat([JPEG_MARKER, Buffer.alloc(size - JPEG_MARKER.length, fill)]);
}

function found(name: string): FoundItem {
  return { name, details: '', savings: 'Buy 1 Get 1 Free', group: 'Deli' };
}

/** Reads every page as one item named after the page, and remembers what it was asked. */
class FakeReader implements PageReader {
  calls: Array<{ jpeg: Buffer; context: PageContext }> = [];
  /** Set to make the next reads throw this. */
  failWith: Error | null = null;

  read(image: Buffer, context: PageContext): Promise<PageReading> {
    this.calls.push({ jpeg: image, context });
    if (this.failWith) return Promise.reject(this.failWith);
    return Promise.resolve({
      validFrom: DETAILS.validFrom,
      validTo: DETAILS.validTo,
      storeName: DETAILS.storeName,
      items: [found(`Item on page ${context.page}`)],
    });
  }
}

/** A store whose saves can be made to fail. */
class FlakyBogoStore extends MemoryBogoStore {
  failing = false;
  override save(ad: BogoAd | null): Promise<void> {
    if (this.failing) return Promise.reject(new Error('disk full: secret-path'));
    return super.save(ad);
  }
}

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

interface Options {
  uploads?: boolean;
  authenticator?: Authenticator;
  logger?: Parameters<typeof buildApp>[0]['logger'];
}

async function startApp(options: Options = {}) {
  const pantry = new PantryService(new MemoryStore(), () => new Date(NOW), 'UTC');
  await pantry.init();
  const store = new FlakyBogoStore();
  const service = new BogoService(
    store,
    () => new Date(NOW),
    () => undefined,
  );
  await service.init();
  const wishlist = new WishlistService(
    new MemoryWishlistStore(),
    () => new Date(NOW),
    () => 'wsh_1',
  );
  await wishlist.init();
  const reader = new FakeReader();
  let ids = 0;
  const readings =
    options.uploads === false
      ? null
      : new BogoReadings({
          reader,
          bogo: service,
          pantry,
          now: () => Date.parse(NOW),
          newId: () => `id_${++ids}`,
        });
  const app = await buildApp({
    service: pantry,
    lookup: notAttemptedLookup(),
    authenticator: options.authenticator ?? devAuthenticator(HOUSEHOLD),
    allowlist: [HOUSEHOLD],
    bogo: { service, readings },
    wishlist: { service: wishlist, checking: 'off' },
    logger: options.logger,
  });
  apps.push(app);
  return { app, service, store, reader, readings };
}

/** An ad with two items, saved straight into the service (no reading needed). */
async function saveAd(service: BogoService): Promise<BogoAd> {
  let n = 0;
  const ad = newAd(
    [
      { ...found('Garden Hummus'), page: 1 },
      { ...found('Mill Road Spaghetti'), page: 2 },
    ],
    DETAILS,
    { adId: 'ad_1', newItemId: () => `item_${++n}` },
    NOW,
  );
  await service.replace(ad);
  return ad;
}

const getState = (app: FastifyInstance) => app.inject({ method: 'GET', url: '/api/bogo' });
const startReading = (app: FastifyInstance) =>
  app.inject({ method: 'POST', url: '/api/bogo/readings' });
const putPage = (
  app: FastifyInstance,
  readingId: string,
  page: number | string,
  body: Buffer,
  contentType = 'image/jpeg',
) =>
  app.inject({
    method: 'PUT',
    url: `/api/bogo/readings/${readingId}/pages/${page}`,
    headers: { 'content-type': contentType },
    payload: body,
  });
const finish = (app: FastifyInstance, readingId: string, payload: object = DETAILS) =>
  app.inject({ method: 'POST', url: `/api/bogo/readings/${readingId}/finish`, payload });
const markItem = (app: FastifyInstance, itemId: string, payload: object) =>
  app.inject({ method: 'POST', url: `/api/bogo/items/${itemId}`, payload });
const removeItem = (app: FastifyInstance, itemId: string, payload: object) =>
  app.inject({ method: 'POST', url: `/api/bogo/items/${itemId}/remove`, payload });

function errorCodeOf(response: { json: () => unknown }): string {
  return (response.json() as { error: { code: string } }).error.code;
}

describe('every /api/bogo route', () => {
  const requests = (): Array<{ method: 'GET' | 'POST' | 'PUT'; url: string; payload?: object }> => [
    { method: 'GET', url: '/api/bogo' },
    { method: 'POST', url: '/api/bogo/readings' },
    { method: 'PUT', url: '/api/bogo/readings/r1/pages/1' },
    { method: 'POST', url: '/api/bogo/readings/r1/finish', payload: DETAILS },
    { method: 'POST', url: '/api/bogo/items/i1', payload: { adId: 'a', toBuy: true } },
    { method: 'POST', url: '/api/bogo/items/i1/remove', payload: { adId: 'a' } },
  ];

  it('is 401 for a stranger and 403 for an account outside the household', async () => {
    const stranger = await startApp({ authenticator: () => Promise.resolve(null) });
    const outsider = await startApp({ authenticator: () => Promise.resolve('other@example.com') });

    for (const request of requests()) {
      const asStranger = await stranger.app.inject(request);
      const asOutsider = await outsider.app.inject(request);
      expect([request.url, asStranger.statusCode]).toEqual([request.url, 401]);
      expect([request.url, asOutsider.statusCode]).toEqual([request.url, 403]);
    }
    // Nothing was read for them.
    expect(stranger.reader.calls).toEqual([]);
    expect(outsider.reader.calls).toEqual([]);
  });
});

describe('GET /api/bogo', () => {
  it('says uploads on or off and returns the ad or null', async () => {
    const on = await startApp();
    const off = await startApp({ uploads: false });
    expect((await getState(on.app)).json()).toEqual({ uploads: 'on', ad: null });
    expect((await getState(off.app)).json()).toEqual({ uploads: 'off', ad: null });

    const ad = await saveAd(on.service);

    const state = (await getState(on.app)).json() as BogoState;
    expect(state.uploads).toBe('on');
    expect(state.ad).toEqual(ad);
  });
});

describe('with uploads off', () => {
  it('the reading routes are 409 bogo_off and the item routes still work', async () => {
    const { app, service, reader } = await startApp({ uploads: false });
    await saveAd(service);

    const responses = [
      await startReading(app),
      await putPage(app, 'r1', 1, jpeg()),
      await finish(app, 'r1'),
    ];
    for (const response of responses) {
      expect(response.statusCode).toBe(409);
      expect(errorCodeOf(response)).toBe('bogo_off');
    }
    expect(reader.calls).toEqual([]);

    const marked = await markItem(app, 'item_1', { adId: 'ad_1', toBuy: true });
    expect(marked.statusCode).toBe(200);
    expect((marked.json() as BogoState).uploads).toBe('off');
    const removed = await removeItem(app, 'item_2', { adId: 'ad_1' });
    expect(removed.statusCode).toBe(200);
    expect((removed.json() as BogoState).ad?.items.map((item) => item.id)).toEqual(['item_1']);
  });
});

describe('PUT /api/bogo/readings/:readingId/pages/:page', () => {
  it('a page of 2 MB is read; one byte more is 413 request_too_large; the JSON routes still refuse more than 64 KB', async () => {
    const { app, reader } = await startApp();
    const { readingId } = (await startReading(app)).json() as { readingId: string };

    const exactly = await putPage(app, readingId, 1, jpeg(2 * MB));
    expect(exactly.statusCode).toBe(200);
    expect(reader.calls).toHaveLength(1);
    expect(reader.calls[0]?.jpeg.length).toBe(2 * MB);

    const oneMore = await putPage(app, readingId, 2, jpeg(2 * MB + 1));
    expect(oneMore.statusCode).toBe(413);
    expect(oneMore.json()).toEqual({
      error: { code: 'request_too_large', message: expect.any(String) },
    });
    expect(oneMore.body).not.toContain('64 KB');
    expect(reader.calls).toHaveLength(1);

    const json = await markItem(app, 'item_1', {
      adId: 'ad_1',
      toBuy: true,
      pad: 'x'.repeat(65_536),
    });
    expect(json.statusCode).toBe(413);
    expect(errorCodeOf(json)).toBe('request_too_large');
    expect(json.body).not.toContain('64 KB');
  });

  it('a page that is not a JPEG, or sent as application/json, is 400 and calls no reader', async () => {
    const { app, reader } = await startApp();
    const { readingId } = (await startReading(app)).json() as { readingId: string };

    const notAJpeg = await putPage(app, readingId, 1, Buffer.from('<html>not a picture</html>'));
    const empty = await putPage(app, readingId, 1, Buffer.alloc(0));
    const tooShort = await putPage(app, readingId, 1, JPEG_MARKER.subarray(0, 2));
    const asJson = await putPage(app, readingId, 1, jpeg(), 'application/json');
    const asJsonObject = await putPage(
      app,
      readingId,
      1,
      Buffer.from('{"a":1}'),
      'application/json',
    );
    const asPng = await putPage(app, readingId, 1, jpeg(), 'image/png');
    const noType = await app.inject({
      method: 'PUT',
      url: `/api/bogo/readings/${readingId}/pages/1`,
    });

    for (const response of [notAJpeg, empty, tooShort, asJson, asJsonObject, asPng, noType]) {
      expect(response.statusCode).toBe(400);
      expect(errorCodeOf(response)).toBe('invalid_request');
    }
    expect(reader.calls).toEqual([]);
  });

  it('page "abc" and page 41 are refused before the reader is called', async () => {
    const { app, reader } = await startApp();
    const { readingId } = (await startReading(app)).json() as { readingId: string };

    // Not a whole number: the address is refused as a bad request.
    for (const page of ['abc', '-1', '1.5', '1e1', ' 5']) {
      const response = await putPage(app, readingId, encodeURIComponent(page), jpeg());
      expect([page, response.statusCode, errorCodeOf(response)]).toEqual([
        page,
        400,
        'invalid_request',
      ]);
    }
    // A whole number outside 1 to 40 is the reading's rule.
    for (const page of [0, 41]) {
      const response = await putPage(app, readingId, page, jpeg());
      expect([page, response.statusCode, errorCodeOf(response)]).toEqual([
        page,
        422,
        'too_many_pages',
      ]);
    }
    expect(reader.calls).toEqual([]);
  });

  it('the JPEG parser belongs to the page route only: the other routes still refuse image/jpeg', async () => {
    const { app } = await startApp();

    const response = await app.inject({
      method: 'POST',
      url: '/api/bogo/readings',
      headers: { 'content-type': 'image/jpeg' },
      payload: jpeg(),
    });

    expect(response.statusCode).toBe(400);
    expect(errorCodeOf(response)).toBe('invalid_request');
  });
});

describe('a reading, start to finish', () => {
  it('start, two pages and finish return the saved ad; GET then shows it', async () => {
    const { app, reader } = await startApp();

    const started = await startReading(app);
    expect(started.statusCode).toBe(200);
    const summary = started.json() as { readingId: string; pagesRead: number[] };
    expect(summary.pagesRead).toEqual([]);

    const page1 = await putPage(app, summary.readingId, 1, jpeg());
    const page2 = await putPage(app, summary.readingId, 2, jpeg());
    expect(page1.json()).toMatchObject({ pagesRead: [1], itemCount: 1 });
    expect(page2.json()).toMatchObject({ pagesRead: [1, 2], itemCount: 2, ...DETAILS });
    expect(reader.calls.map((call) => call.context.page)).toEqual([1, 2]);

    const done = await finish(app, summary.readingId);

    expect(done.statusCode).toBe(200);
    const state = done.json() as BogoState;
    expect(state.uploads).toBe('on');
    expect(state.ad).toMatchObject(DETAILS);
    expect(state.ad?.items.map((item) => item.name)).toEqual(['Item on page 1', 'Item on page 2']);
    expect((await getState(app)).json()).toEqual(state);
  });

  it('a body of finish with an extra field or a missing one is 400', async () => {
    const { app } = await startApp();
    const { readingId } = (await startReading(app)).json() as { readingId: string };

    const extra = await finish(app, readingId, { ...DETAILS, adId: 'x' });
    const missing = await finish(app, readingId, { validFrom: '2026-12-09' });

    expect(extra.statusCode).toBe(400);
    expect(missing.statusCode).toBe(400);
  });

  it('a failed save is 503 store_unavailable, logged, and the reading can be saved again', async () => {
    const lines: string[] = [];
    const { app, store } = await startApp({
      logger: { level: 'error', stream: { write: (line: string) => lines.push(line) } },
    });
    const { readingId } = (await startReading(app)).json() as { readingId: string };
    await putPage(app, readingId, 1, jpeg());

    store.failing = true;
    const failed = await finish(app, readingId);
    store.failing = false;
    const retried = await finish(app, readingId);

    expect(failed.statusCode).toBe(503);
    expect(errorCodeOf(failed)).toBe('store_unavailable');
    expect(failed.body).not.toContain('secret-path');
    expect(lines.join('')).toContain('secret-path');
    expect(retried.statusCode).toBe(200);
  });
});

describe('reading errors', () => {
  it('each ReadingError code gets its status', async () => {
    const expected: Array<[ReadingErrorCode, number]> = [
      ['reading_gone', 404],
      ['too_many_pages', 422],
      ['page_tries_used', 422],
      ['page_failed', 422],
      ['no_items', 422],
      ['invalid_dates', 422],
      ['claude_unavailable', 503],
    ];
    for (const [code, status] of expected) {
      const { app, readings } = await startApp();
      const { readingId } = (await startReading(app)).json() as { readingId: string };
      vi.spyOn(readings as BogoReadings, 'readPage').mockRejectedValue(new ReadingError(code));
      vi.spyOn(readings as BogoReadings, 'finish').mockRejectedValue(new ReadingError(code));

      const page = await putPage(app, readingId, 1, jpeg());
      const done = await finish(app, readingId);

      expect([code, page.statusCode, errorCodeOf(page)]).toEqual([code, status, code]);
      expect([code, done.statusCode, errorCodeOf(done)]).toEqual([code, status, code]);
    }
  });

  it('the real service gives these codes: a lost reading, a page whose tries are used, no items', async () => {
    const { app, reader } = await startApp();

    const gone = await putPage(app, 'nope', 1, jpeg());
    expect([gone.statusCode, errorCodeOf(gone)]).toEqual([404, 'reading_gone']);

    const { readingId } = (await startReading(app)).json() as { readingId: string };
    const noItems = await finish(app, readingId);
    expect([noItems.statusCode, errorCodeOf(noItems)]).toEqual([422, 'no_items']);

    reader.failWith = new BogoCallFailedError('bad page', 'other');
    for (let i = 0; i < 3; i += 1) {
      const failed = await putPage(app, readingId, 1, jpeg());
      expect([failed.statusCode, errorCodeOf(failed)]).toEqual([422, 'page_failed']);
    }
    const used = await putPage(app, readingId, 1, jpeg());
    expect([used.statusCode, errorCodeOf(used)]).toEqual([422, 'page_tries_used']);

    reader.failWith = new BogoUnavailableError('no key', '401 AuthenticationError');
    const unavailable = await putPage(app, readingId, 2, jpeg());
    expect([unavailable.statusCode, errorCodeOf(unavailable)]).toEqual([503, 'claude_unavailable']);

    const badDates = await finish(app, readingId, { ...DETAILS, validTo: '2026-12-01' });
    expect([badDates.statusCode, errorCodeOf(badDates)]).toEqual([422, 'invalid_dates']);
  });

  it('a reader bug is a 500 that never echoes what it said', async () => {
    const lines: string[] = [];
    const { app, reader } = await startApp({
      logger: { level: 'error', stream: { write: (line: string) => lines.push(line) } },
    });
    const { readingId } = (await startReading(app)).json() as { readingId: string };
    reader.failWith = new TypeError('secret-token-in-a-bug');

    const response = await putPage(app, readingId, 1, jpeg());

    expect(response.statusCode).toBe(500);
    expect(errorCodeOf(response)).toBe('internal_error');
    expect(response.body).not.toContain('secret-token-in-a-bug');
  });
});

describe('the items of the saved ad', () => {
  it('mark, tick and remove return the new state; a wrong adId is 409 ad_replaced; an unknown item is 404', async () => {
    const { app, service } = await startApp();
    await saveAd(service);

    const marked = await markItem(app, 'item_1', { adId: 'ad_1', toBuy: true });
    const ticked = await markItem(app, 'item_1', { adId: 'ad_1', bought: true });
    expect(marked.statusCode).toBe(200);
    expect((marked.json() as BogoState).ad?.items[0]?.toBuyAt).not.toBe('');
    expect((ticked.json() as BogoState).ad?.items[0]).toMatchObject({ bought: true });

    const wrongAd = await markItem(app, 'item_1', { adId: 'ad_0', toBuy: false });
    expect([wrongAd.statusCode, errorCodeOf(wrongAd)]).toEqual([409, 'ad_replaced']);
    const wrongAdRemove = await removeItem(app, 'item_1', { adId: 'ad_0' });
    expect([wrongAdRemove.statusCode, errorCodeOf(wrongAdRemove)]).toEqual([409, 'ad_replaced']);
    // The refused change left the saved ad as it was.
    expect(service.current()?.items[0]).toMatchObject({ bought: true });

    const unknown = await markItem(app, 'item_9', { adId: 'ad_1', toBuy: true });
    const unknownRemove = await removeItem(app, 'item_9', { adId: 'ad_1' });
    expect([unknown.statusCode, errorCodeOf(unknown)]).toEqual([404, 'unknown_item']);
    expect([unknownRemove.statusCode, errorCodeOf(unknownRemove)]).toEqual([404, 'unknown_item']);

    const removed = await removeItem(app, 'item_1', { adId: 'ad_1' });
    expect(removed.statusCode).toBe(200);
    expect((removed.json() as BogoState).ad?.items.map((item) => item.id)).toEqual(['item_2']);
  });

  it('with no saved ad, an item route is 409 ad_replaced', async () => {
    const { app } = await startApp();

    const marked = await markItem(app, 'item_1', { adId: 'ad_1', toBuy: true });
    const removed = await removeItem(app, 'item_1', { adId: 'ad_1' });

    expect([marked.statusCode, errorCodeOf(marked)]).toEqual([409, 'ad_replaced']);
    expect([removed.statusCode, errorCodeOf(removed)]).toEqual([409, 'ad_replaced']);
  });

  it('a body with neither toBuy nor bought, or with an extra field, is 400', async () => {
    const { app, service } = await startApp();
    await saveAd(service);

    const bodies: object[] = [
      { adId: 'ad_1' },
      { adId: 'ad_1', extra: true },
      { adId: 'ad_1', toBuy: true, extra: 1 },
      { adId: 'ad_1', toBuy: 'yes' },
      { toBuy: true },
      {},
    ];
    for (const body of bodies) {
      const response = await markItem(app, 'item_1', body);
      expect([JSON.stringify(body), response.statusCode]).toEqual([JSON.stringify(body), 400]);
    }
    const strictRemove = await removeItem(app, 'item_1', { adId: 'ad_1', extra: true });
    expect(strictRemove.statusCode).toBe(400);
  });

  it('a failed save is 503 store_unavailable and changes nothing', async () => {
    const lines: string[] = [];
    const { app, service, store } = await startApp({
      logger: { level: 'error', stream: { write: (line: string) => lines.push(line) } },
    });
    await saveAd(service);
    store.failing = true;

    const response = await markItem(app, 'item_1', { adId: 'ad_1', toBuy: true });

    expect([response.statusCode, errorCodeOf(response)]).toEqual([503, 'store_unavailable']);
    expect(response.body).not.toContain('secret-path');
    expect(lines.join('')).toContain('secret-path');
    expect(service.current()?.items[0]?.toBuyAt).toBe('');
  });
});

describe('privacy', () => {
  it('no answer and no log line holds the page bytes', async () => {
    const lines: string[] = [];
    const { app, reader } = await startApp({
      logger: { level: 'trace', stream: { write: (line: string) => lines.push(line) } },
    });
    const secret = 'PAGE-BYTES-0123456789';
    const picture = Buffer.concat([JPEG_MARKER, Buffer.from(secret)]);
    const { readingId } = (await startReading(app)).json() as { readingId: string };

    const answers = [
      await putPage(app, readingId, 1, picture),
      await putPage(app, readingId, 99, picture),
      await putPage(app, 'unknown', 1, picture),
      await putPage(app, readingId, 1, Buffer.from(secret)),
      await putPage(app, readingId, 2, Buffer.concat([picture, Buffer.alloc(2 * MB)])),
      await finish(app, readingId),
      await getState(app),
    ];

    for (const answer of answers) expect(answer.body).not.toContain(secret);
    expect(lines.join('')).not.toContain(secret);
    expect(lines.join('')).not.toContain(picture.toString('base64'));
    // The reader did get the bytes: that is the one place they go.
    expect(reader.calls[0]?.jpeg.equals(picture)).toBe(true);
  });
});
