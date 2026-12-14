import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BogoAd } from '../../domain/bogo';
import * as api from '../api';
import { bogoAd, wishlistState } from './test-bogo';
import { useWishlist } from './useWishlist';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  getWishlist: vi.fn(),
  addWish: vi.fn(),
  removeWish: vi.fn(),
  dismissWishlistNotice: vi.fn(),
}));

const getWishlist = vi.mocked(api.getWishlist);
const addWish = vi.mocked(api.addWish);
const removeWish = vi.mocked(api.removeWish);
const dismissWishlistNotice = vi.mocked(api.dismissWishlistNotice);

/** A day inside the test ad's week (Dec 9 to 15), as the pantry's snapshot gives it. */
const TODAY = '2026-12-10';
const AD = bogoAd(['Publix Hummus']);

const waiting = wishlistState(['Greek yogurt']);
const checked = wishlistState([
  {
    text: 'Greek yogurt',
    answer: { adId: 'ad_1', itemIds: [], checkedAt: '2026-12-08T10:00:00.000Z' },
  },
]);

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

/** Moves the fake clock on a second at a time, each step in its own act (see useBogo.test). */
async function wait(ms: number) {
  for (let left = ms; left > 0; left -= 1_000) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(left, 1_000));
    });
  }
  if (ms === 0) await act(async () => vi.advanceTimersByTimeAsync(0));
}

async function renderLoaded(ad: BogoAd | null = AD, today: string | null = TODAY) {
  const view = renderHook(() => useWishlist(ad, today));
  await wait(0);
  expect(view.result.current.status).toBe('ready');
  expect(getWishlist).toHaveBeenCalledTimes(1);
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 8, 14, 0, 0));
  getWishlist.mockReset().mockResolvedValue(waiting);
  addWish.mockReset();
  removeWish.mockReset();
  dismissWishlistNotice.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'visibilityState');
});

describe('useWishlist: loading', () => {
  it('starts loading, then holds the state the server sent', async () => {
    const view = renderHook(() => useWishlist(AD, TODAY));
    expect(view.result.current.status).toBe('loading');
    expect(view.result.current.state).toBeNull();

    await wait(0);

    expect(view.result.current.status).toBe('ready');
    expect(view.result.current.errorCode).toBeNull();
    expect(view.result.current.state).toEqual(waiting);
  });

  it('reports the code when the first load fails', async () => {
    getWishlist.mockRejectedValue(new api.ApiError('not_signed_in', 'no'));
    const view = renderHook(() => useWishlist(AD, TODAY));

    await wait(0);

    expect(view.result.current.status).toBe('error');
    expect(view.result.current.errorCode).toBe('not_signed_in');
    expect(view.result.current.state).toBeNull();
  });

  it('keeps the old state and reports the code when a later load fails', async () => {
    const view = await renderLoaded();
    getWishlist.mockRejectedValueOnce(new api.ApiError('network_error', 'down'));

    await act(() => view.result.current.reload());

    expect(view.result.current.status).toBe('error');
    expect(view.result.current.errorCode).toBe('network_error');
    expect(view.result.current.state).toEqual(waiting);
  });

  it('a good reload after a failed one clears the error', async () => {
    const view = await renderLoaded();
    getWishlist.mockRejectedValueOnce(new api.ApiError('network_error', 'down'));
    await act(() => view.result.current.reload());

    await act(() => view.result.current.reload());

    expect(view.result.current.status).toBe('ready');
    expect(view.result.current.errorCode).toBeNull();
  });

  it('drops a load that finishes after a newer one started', async () => {
    const view = await renderLoaded();
    let finishOld: (state: typeof waiting) => void = () => undefined;
    getWishlist.mockReturnValueOnce(new Promise((resolve) => (finishOld = resolve)));
    getWishlist.mockResolvedValueOnce(checked);

    let oldLoad: Promise<void> = Promise.resolve();
    await act(async () => {
      oldLoad = view.result.current.reload();
      await view.result.current.reload();
    });
    expect(view.result.current.state).toEqual(checked);

    await act(async () => {
      finishOld(waiting);
      await oldLoad;
    });

    expect(view.result.current.state).toEqual(checked);
  });

  it('drops a load that finishes after a change was applied', async () => {
    const view = await renderLoaded();
    let finishOld: (state: typeof waiting) => void = () => undefined;
    getWishlist.mockReturnValueOnce(new Promise((resolve) => (finishOld = resolve)));
    const added = wishlistState(['Greek yogurt', 'Salmon']);
    addWish.mockResolvedValue(added);

    let oldLoad: Promise<void> = Promise.resolve();
    await act(async () => {
      oldLoad = view.result.current.reload();
      await view.result.current.add('Salmon');
    });
    await act(async () => {
      finishOld(waiting);
      await oldLoad;
    });

    expect(view.result.current.state).toEqual(added);
  });
});

describe('useWishlist: changing the list', () => {
  it('add sends the text and holds the state the server answers with', async () => {
    const view = await renderLoaded();
    const next = wishlistState(['Greek yogurt', 'Salmon']);
    addWish.mockResolvedValue(next);

    await act(() => view.result.current.add('Salmon'));

    expect(addWish).toHaveBeenCalledWith('Salmon');
    expect(view.result.current.state).toEqual(next);
    expect(view.result.current.status).toBe('ready');
    expect(getWishlist).toHaveBeenCalledTimes(1);
  });

  it('a refused add leaves the state as it was and rejects with the ApiError', async () => {
    const view = await renderLoaded();
    addWish.mockRejectedValue(
      new api.ApiError('duplicate_wish', 'That is already on the wishlist'),
    );

    let failure: unknown;
    await act(async () => {
      failure = await view.result.current.add('Greek yogurt').catch((e: unknown) => e);
    });

    expect(failure).toBeInstanceOf(api.ApiError);
    expect((failure as api.ApiError).code).toBe('duplicate_wish');
    expect(view.result.current.state).toEqual(waiting);
    expect(view.result.current.status).toBe('ready');
    expect(getWishlist).toHaveBeenCalledTimes(1);
  });

  it('remove sends the wish id and holds the state the server answers with', async () => {
    const view = await renderLoaded();
    const next = wishlistState([]);
    removeWish.mockResolvedValue(next);

    await act(() => view.result.current.remove('wsh_1'));

    expect(removeWish).toHaveBeenCalledWith('wsh_1');
    expect(view.result.current.state).toEqual(next);
  });

  it('a refused remove leaves the state as it was and rejects with the ApiError', async () => {
    const view = await renderLoaded();
    removeWish.mockRejectedValue(new api.ApiError('unknown_wish', 'gone'));

    let failure: unknown;
    await act(async () => {
      failure = await view.result.current.remove('wsh_9').catch((e: unknown) => e);
    });

    expect((failure as api.ApiError).code).toBe('unknown_wish');
    expect(view.result.current.state).toEqual(waiting);
  });

  it('dismissNotice holds the state the server answers with', async () => {
    getWishlist.mockResolvedValue(
      wishlistState(['Greek yogurt'], {
        wishlist: { ...waiting.wishlist, startedAgainAt: '2026-12-08T09:00:00.000Z' },
      }),
    );
    const view = await renderLoaded();
    dismissWishlistNotice.mockResolvedValue(waiting);

    await act(() => view.result.current.dismissNotice());

    expect(dismissWishlistNotice).toHaveBeenCalledTimes(1);
    expect(view.result.current.state).toEqual(waiting);
  });

  it('a refused dismissNotice rejects with the ApiError and keeps the state', async () => {
    const view = await renderLoaded();
    dismissWishlistNotice.mockRejectedValue(new api.ApiError('wishlist_unavailable', 'no'));

    let failure: unknown;
    await act(async () => {
      failure = await view.result.current.dismissNotice().catch((e: unknown) => e);
    });

    expect((failure as api.ApiError).code).toBe('wishlist_unavailable');
    expect(view.result.current.state).toEqual(waiting);
  });
});

describe('useWishlist: reloading while a check is pending', () => {
  it('reloads every 4 seconds, and stops when the wishes are checked', async () => {
    getWishlist
      .mockResolvedValueOnce(waiting)
      .mockResolvedValueOnce(waiting)
      .mockResolvedValueOnce(checked);
    await renderLoaded();

    await wait(3_999);
    expect(getWishlist).toHaveBeenCalledTimes(1);
    await wait(1);
    expect(getWishlist).toHaveBeenCalledTimes(2);
    await wait(4_000);
    expect(getWishlist).toHaveBeenCalledTimes(3); // this answer is the checked one

    await wait(5 * 60_000);
    expect(getWishlist).toHaveBeenCalledTimes(3);
  });

  it('slows to every 30 seconds after 2 minutes, without starting the 2 minutes again on each answer', async () => {
    // Each answer is a new object: a hook that restarted on every answer would never slow down.
    getWishlist.mockImplementation(() => Promise.resolve({ ...waiting }));
    await renderLoaded();

    await wait(10 * 60_000);

    // 30 fast reloads in the first 2 minutes, then one every 30 seconds for 8 minutes.
    expect(getWishlist).toHaveBeenCalledTimes(1 + 30 + 16);
  });

  it('starts reloading when a wish is added while nothing was pending', async () => {
    getWishlist.mockResolvedValue(wishlistState([]));
    const view = await renderLoaded();
    await wait(60_000);
    expect(getWishlist).toHaveBeenCalledTimes(1);
    addWish.mockResolvedValue(waiting);
    getWishlist.mockResolvedValue(waiting);

    await act(() => view.result.current.add('Greek yogurt'));
    await wait(4_000);

    expect(getWishlist).toHaveBeenCalledTimes(2);
  });

  const gaveUp = wishlistState(['Greek yogurt'], {
    wishlist: { ...waiting.wishlist, gaveUpAdId: 'ad_1' },
  });
  const answeredForAnotherAd = wishlistState([
    {
      text: 'Greek yogurt',
      answer: { adId: 'ad_0', itemIds: [], checkedAt: '2026-12-01T10:00:00.000Z' },
    },
  ]);

  it.each([
    ['every wish has an answer for this ad', checked, AD, TODAY, 'visible'],
    ['the list is empty', wishlistState([]), AD, TODAY, 'visible'],
    ['checking is off', wishlistState(['Greek yogurt'], { checking: 'off' }), AD, TODAY, 'visible'],
    [
      'the list is not available',
      wishlistState(['Greek yogurt'], { available: false }),
      AD,
      TODAY,
      'visible',
    ],
    ['the checker gave up on this ad', gaveUp, AD, TODAY, 'visible'],
    ['there is no ad', waiting, null, TODAY, 'visible'],
    ['the day is not known yet', waiting, AD, null, 'visible'],
    ['the ad is already over', waiting, AD, '2026-12-16', 'visible'],
    ['the page is hidden', waiting, AD, TODAY, 'hidden'],
  ] as const)('does not reload when %s', async (_name, state, ad, today, visibility) => {
    getWishlist.mockResolvedValue(state);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: visibility });
    await renderLoaded(ad, today);

    await wait(5 * 60_000);

    expect(getWishlist).toHaveBeenCalledTimes(1);
  });

  it('reloads when the only answers are for an earlier ad', async () => {
    getWishlist.mockResolvedValue(answeredForAnotherAd);
    await renderLoaded();

    await wait(4_000);

    expect(getWishlist).toHaveBeenCalledTimes(2);
  });

  it('reloads for an upcoming ad (today before it starts)', async () => {
    await renderLoaded(AD, '2026-12-08');

    await wait(4_000);

    expect(getWishlist).toHaveBeenCalledTimes(2);
  });

  it('starts once the day is known', async () => {
    let today: string | null = null;
    const view = renderHook(() => useWishlist(AD, today));
    await wait(0);
    await wait(60_000);
    expect(getWishlist).toHaveBeenCalledTimes(1);

    today = TODAY;
    view.rerender();
    await wait(4_000);

    expect(getWishlist).toHaveBeenCalledTimes(2);
  });

  it('stops for the old ad and checks again for a new one', async () => {
    getWishlist.mockResolvedValue(checked);
    let ad: BogoAd = AD;
    const view = renderHook(() => useWishlist(ad, TODAY));
    await wait(0);
    await wait(60_000);
    expect(getWishlist).toHaveBeenCalledTimes(1);

    ad = bogoAd(['Salmon'], { id: 'ad_2' });
    view.rerender();
    await wait(4_000);

    expect(getWishlist).toHaveBeenCalledTimes(2);
  });

  it('stops while the page is hidden and starts again when it is shown', async () => {
    await renderLoaded();
    await wait(4_000);
    expect(getWishlist).toHaveBeenCalledTimes(2);

    setVisibility('hidden');
    await wait(20_000);
    expect(getWishlist).toHaveBeenCalledTimes(2);

    setVisibility('visible');
    await wait(4_000);
    expect(getWishlist).toHaveBeenCalledTimes(3);
  });

  it('a failed reload stops the quiet reloads for good, and the state stays', async () => {
    getWishlist
      .mockResolvedValueOnce(waiting)
      .mockRejectedValueOnce(new api.ApiError('not_signed_in', 'Sign in again'));
    const view = await renderLoaded();

    await wait(4_000);
    expect(view.result.current.status).toBe('error');

    await wait(5 * 60_000);

    expect(getWishlist).toHaveBeenCalledTimes(2);
    expect(view.result.current.state).toEqual(waiting);
  });

  it('stops its timer when the tab is closed', async () => {
    const view = await renderLoaded();
    view.unmount();

    await wait(5 * 60_000);

    expect(getWishlist).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
