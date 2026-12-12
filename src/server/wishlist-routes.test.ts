import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { EMPTY_WISHLIST, type Wishlist } from '../domain/wishlist';
import { NOW } from '../domain/test-helpers';
import { buildApp } from './app';
import { devAuthenticator, type Authenticator } from './auth';
import { BogoService } from './bogo-service';
import { MemoryBogoStore } from './bogo-store';
import { notAttemptedLookup } from './lookup';
import { PantryService } from './service';
import { MemoryStore } from './store';
import type { WishlistState } from './wishlist-routes';
import { WishlistService } from './wishlist-service';
import { MemoryWishlistStore, WishlistUnreadableError, type WishlistStore } from './wishlist-store';

const HOUSEHOLD = 'household@example.com';

/** A store whose saves can be made to fail, and whose load can be made to fail. */
class FlakyWishlistStore extends MemoryWishlistStore {
  failing = false;
  loadError: Error | null = null;
  saves = 0;

  override load(): ReturnType<WishlistStore['load']> {
    return this.loadError ? Promise.reject(this.loadError) : super.load();
  }

  override save(list: Wishlist): Promise<void> {
    this.saves += 1;
    if (this.failing) return Promise.reject(new Error('disk full: secret-path'));
    return super.save(list);
  }
}

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

interface Options {
  authenticator?: Authenticator;
  checking?: 'on' | 'off';
  loadError?: Error;
  /** What the wishlist file already holds. */
  initial?: Wishlist;
  /** Collects what the app logs, one line of JSON each. */
  logLines?: string[];
}

async function startApp(options: Options = {}) {
  const pantry = new PantryService(new MemoryStore(), () => new Date(NOW), 'UTC');
  await pantry.init();
  const bogo = new BogoService(new MemoryBogoStore(), () => new Date(NOW));
  await bogo.init();

  const store = new FlakyWishlistStore();
  store.loadError = options.loadError ?? null;
  if (options.initial !== undefined) await store.save(options.initial);
  store.saves = 0;
  let ids = 0;
  const wishlistLog: string[] = [];
  const service = new WishlistService(
    store,
    () => new Date(NOW),
    () => `wsh_${++ids}`,
    (line) => wishlistLog.push(line),
  );
  await service.init();

  const logLines = options.logLines;
  const app = await buildApp({
    service: pantry,
    lookup: notAttemptedLookup(),
    authenticator: options.authenticator ?? devAuthenticator(HOUSEHOLD),
    allowlist: [HOUSEHOLD],
    bogo: { service: bogo, readings: null },
    wishlist: { service, checking: options.checking ?? 'off' },
    logger:
      logLines === undefined
        ? undefined
        : {
            level: 'error',
            stream: new Writable({
              write(chunk: Buffer, _encoding, done) {
                logLines.push(chunk.toString());
                done();
              },
            }),
          },
  });
  apps.push(app);
  return { app, service, store, wishlistLog };
}

const getState = (app: FastifyInstance) => app.inject({ method: 'GET', url: '/api/wishlist' });
const addWish = (app: FastifyInstance, payload: unknown) =>
  app.inject({ method: 'POST', url: '/api/wishlist/wishes', payload: payload as object });
const removeWish = (app: FastifyInstance, wishId: string) =>
  app.inject({ method: 'POST', url: `/api/wishlist/wishes/${wishId}/remove` });
const dismiss = (app: FastifyInstance) =>
  app.inject({ method: 'POST', url: '/api/wishlist/notice/dismiss' });

function errorOf(response: { json: () => unknown }): { code: string; message: string } {
  return (response.json() as { error: { code: string; message: string } }).error;
}

describe('every /api/wishlist route', () => {
  const requests = (): Array<{ method: 'GET' | 'POST'; url: string; payload?: object }> => [
    { method: 'GET', url: '/api/wishlist' },
    { method: 'POST', url: '/api/wishlist/wishes', payload: { text: 'coffee' } },
    { method: 'POST', url: '/api/wishlist/wishes/w1/remove' },
    { method: 'POST', url: '/api/wishlist/notice/dismiss' },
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
    // Nothing was saved for them.
    expect(stranger.store.saves).toBe(0);
    expect(outsider.store.saves).toBe(0);
  });
});

describe('GET /api/wishlist', () => {
  it('answers available, whether checking is on, and the list', async () => {
    const off = await startApp();
    const on = await startApp({ checking: 'on' });

    expect((await getState(off.app)).json()).toEqual({
      available: true,
      checking: 'off',
      wishlist: EMPTY_WISHLIST,
    } satisfies WishlistState);
    expect((await getState(on.app)).json()).toMatchObject({ available: true, checking: 'on' });
  });

  it('answers available: false with an empty list when the file could not be loaded', async () => {
    const { app } = await startApp({ loadError: new WishlistUnreadableError('EISDIR') });

    const response = await getState(app);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      available: false,
      checking: 'off',
      wishlist: EMPTY_WISHLIST,
    });
  });
});

describe('POST /api/wishlist/wishes', () => {
  it('adds a wish and returns the state with it', async () => {
    const { app } = await startApp({ checking: 'on' });

    const response = await addWish(app, { text: 'Garden hummus' });

    expect(response.statusCode).toBe(200);
    const state = response.json<WishlistState>();
    expect(state).toMatchObject({ available: true, checking: 'on' });
    expect(state.wishlist.wishes).toEqual([
      { id: 'wsh_1', text: 'Garden hummus', addedAt: new Date(NOW).toISOString(), answer: null },
    ]);
    expect((await getState(app)).json<WishlistState>().wishlist.wishes).toHaveLength(1);
  });

  it('stores a pasted three-line text as one line', async () => {
    const { app } = await startApp();

    const response = await addWish(app, { text: '  Garden\nhummus\t\r\n  classic  ' });

    expect(response.statusCode).toBe(200);
    expect(response.json<WishlistState>().wishlist.wishes[0]?.text).toBe('Garden hummus classic');
  });

  it.each([
    ['spaces only', '     '],
    ['1 character', 'a'],
    ['81 characters', 'a'.repeat(81)],
  ])('refuses %s with 422 invalid_wish and our own sentence', async (_name, text) => {
    const { app, store } = await startApp();

    const response = await addWish(app, { text });

    expect(response.statusCode).toBe(422);
    expect(errorOf(response)).toEqual({
      code: 'invalid_wish',
      message: 'A wishlist item needs 2 to 80 characters',
    });
    expect(store.saves).toBe(0);
  });

  it('accepts 80 characters', async () => {
    const { app } = await startApp();

    expect((await addWish(app, { text: 'a'.repeat(80) })).statusCode).toBe(200);
  });

  it('refuses 501 characters from the schema, with 400', async () => {
    const { app, store } = await startApp();

    const response = await addWish(app, { text: 'a'.repeat(501) });

    expect(response.statusCode).toBe(400);
    expect(errorOf(response).code).toBe('invalid_request');
    expect(store.saves).toBe(0);
  });

  it('refuses an extra body field, a missing text and a text that is not a string', async () => {
    const { app, store } = await startApp();

    for (const payload of [{ text: 'coffee', extra: 1 }, {}, { text: 5 }]) {
      const response = await addWish(app, payload);
      expect([payload, response.statusCode]).toEqual([payload, 400]);
    }
    expect(store.saves).toBe(0);
  });

  it('answers a duplicate with 409 and the exact sentence', async () => {
    const { app } = await startApp();
    await addWish(app, { text: 'Garden hummus' });

    const response = await addWish(app, { text: '  garden   HUMMUS ' });

    expect(response.statusCode).toBe(409);
    expect(errorOf(response)).toEqual({
      code: 'duplicate_wish',
      message: 'That is already on the wishlist',
    });
  });

  it('answers a full list with 422 wishlist_full', async () => {
    const { app } = await startApp();
    for (let n = 0; n < 100; n += 1) {
      expect((await addWish(app, { text: `item number ${n}` })).statusCode).toBe(200);
    }

    const response = await addWish(app, { text: 'one more thing' });

    expect(response.statusCode).toBe(422);
    expect(errorOf(response)).toEqual({
      code: 'wishlist_full',
      message: 'The wishlist is full (100 items). Remove one first',
    });
  });
});

describe('POST /api/wishlist/wishes/:wishId/remove', () => {
  it('removes the wish and returns the state without it', async () => {
    const { app } = await startApp();
    await addWish(app, { text: 'Garden hummus' });
    await addWish(app, { text: 'Spaghetti' });

    const response = await removeWish(app, 'wsh_1');

    expect(response.statusCode).toBe(200);
    expect(response.json<WishlistState>().wishlist.wishes.map((wish) => wish.text)).toEqual([
      'Spaghetti',
    ]);
  });

  it('answers 404 unknown_wish for an id that is not on the list', async () => {
    const { app } = await startApp();

    const response = await removeWish(app, 'wsh_nope');

    expect(response.statusCode).toBe(404);
    expect(errorOf(response)).toEqual({
      code: 'unknown_wish',
      message: 'That item is not on the wishlist',
    });
  });
});

describe('POST /api/wishlist/notice/dismiss', () => {
  it('clears the started again notice', async () => {
    const { app } = await startApp({ initial: { ...EMPTY_WISHLIST, startedAgainAt: NOW } });

    expect((await getState(app)).json<WishlistState>().wishlist.startedAgainAt).toBe(NOW);
    const response = await dismiss(app);

    expect(response.statusCode).toBe(200);
    expect(response.json<WishlistState>().wishlist.startedAgainAt).toBe('');
  });
});

describe('an unavailable wishlist', () => {
  it('refuses add, remove and dismiss with 503 wishlist_unavailable, and saves nothing', async () => {
    const { app, store } = await startApp({
      loadError: new WishlistUnreadableError('newer_version'),
    });

    for (const response of [
      await addWish(app, { text: 'Garden hummus' }),
      await removeWish(app, 'wsh_1'),
      await dismiss(app),
    ]) {
      expect(response.statusCode).toBe(503);
      expect(errorOf(response)).toEqual({
        code: 'wishlist_unavailable',
        message: 'The wishlist could not be loaded',
      });
    }
    expect(store.saves).toBe(0);
  });
});

describe('a store that fails on save', () => {
  it('answers 503 wishlist_store_unavailable and changes nothing', async () => {
    const { app, store } = await startApp();
    store.failing = true;

    const response = await addWish(app, { text: 'Garden hummus' });

    expect(response.statusCode).toBe(503);
    expect(errorOf(response)).toEqual({
      code: 'wishlist_store_unavailable',
      message: 'The wishlist could not be saved. Nothing was changed; try again in a moment',
    });
    store.failing = false;
    expect((await getState(app)).json<WishlistState>().wishlist.wishes).toEqual([]);
  });

  it('holds no wish text in the response or in the log', async () => {
    const logLines: string[] = [];
    const { app, store } = await startApp({ logLines });
    store.failing = true;

    const added = await addWish(app, { text: 'Zanzibar saffron' });
    store.failing = false;
    await addWish(app, { text: 'Zanzibar pepper' });
    store.failing = true;
    const removed = await removeWish(app, 'wsh_2');

    expect(added.statusCode).toBe(503);
    expect(removed.statusCode).toBe(503);
    expect(logLines.length).toBeGreaterThan(0);
    for (const text of [added.body, removed.body, ...logLines]) {
      expect(text).not.toMatch(/zanzibar|saffron/i);
    }
  });
});
