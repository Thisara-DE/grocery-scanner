import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../api';
import { bogoAd, bogoState, marked, matched } from './test-bogo';
import { useBogo } from './useBogo';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  getBogo: vi.fn(),
  changeBogoItem: vi.fn(),
  removeBogoItem: vi.fn(),
}));

const getBogo = vi.mocked(api.getBogo);
const changeBogoItem = vi.mocked(api.changeBogoItem);
const removeBogoItem = vi.mocked(api.removeBogoItem);

/** A day inside the test ads' week (Dec 9 to 15), as the pantry's snapshot gives it. */
const TODAY = '2026-12-10';

const unmatched = bogoState(bogoAd(['Publix Hummus', 'Baguette']));
const done = bogoState(matched(bogoAd(['Publix Hummus', 'Baguette']), []));

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

/** Moves the fake clock on a second at a time, each step in its own act (see useSortingPoll.test). */
async function wait(ms: number) {
  for (let left = ms; left > 0; left -= 1_000) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(left, 1_000));
    });
  }
  if (ms === 0) await act(async () => vi.advanceTimersByTimeAsync(0));
}

async function renderLoaded(today: string | null = TODAY) {
  const view = renderHook(() => useBogo(today));
  await wait(0);
  expect(view.result.current.status).toBe('ready');
  expect(getBogo).toHaveBeenCalledTimes(1);
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 8, 14, 0, 0));
  getBogo.mockReset().mockResolvedValue(unmatched);
  changeBogoItem.mockReset();
  removeBogoItem.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'visibilityState');
});

describe('useBogo: loading', () => {
  it('starts loading, then holds the state the server sent', async () => {
    const view = renderHook(() => useBogo(TODAY));
    expect(view.result.current.status).toBe('loading');
    expect(view.result.current.state).toBeNull();

    await wait(0);

    expect(view.result.current.status).toBe('ready');
    expect(view.result.current.state).toEqual(unmatched);
  });

  it('keeps the old state and reports the code when a load fails', async () => {
    const view = await renderLoaded();
    getBogo.mockRejectedValueOnce(new api.ApiError('network_error', 'down'));

    await act(() => view.result.current.reload());

    expect(view.result.current.status).toBe('error');
    expect(view.result.current.errorCode).toBe('network_error');
    expect(view.result.current.state).toEqual(unmatched);
  });
});

describe('useBogo: reloading while the stock is being checked', () => {
  it('reloads every 4 seconds, and stops when the stock is checked', async () => {
    getBogo
      .mockResolvedValueOnce(unmatched)
      .mockResolvedValueOnce(unmatched)
      .mockResolvedValueOnce(done);
    await renderLoaded();

    await wait(3_999);
    expect(getBogo).toHaveBeenCalledTimes(1);
    await wait(1);
    expect(getBogo).toHaveBeenCalledTimes(2);
    await wait(4_000);
    expect(getBogo).toHaveBeenCalledTimes(3); // this answer is the checked one

    await wait(5 * 60_000);
    expect(getBogo).toHaveBeenCalledTimes(3);
  });

  it('slows to every 30 seconds after 2 minutes, without starting the 2 minutes again on each answer', async () => {
    // Each answer is a new object: a hook that restarted on every answer would never slow down.
    getBogo.mockImplementation(() => Promise.resolve({ ...unmatched }));
    await renderLoaded();

    await wait(10 * 60_000);

    // 30 fast reloads in the first 2 minutes, then one every 30 seconds for 8 minutes.
    expect(getBogo).toHaveBeenCalledTimes(1 + 30 + 16);
  });

  it.each([
    ['the stock is checked', done, 'visible'],
    ['the matcher gave up', bogoState(bogoAd(['Baguette'], { matchGaveUp: true })), 'visible'],
    ['uploads are off, so nothing matches', bogoState(bogoAd(['Baguette']), 'off'), 'visible'],
    ['there is no ad', bogoState(null), 'visible'],
    ['the page is hidden', unmatched, 'hidden'],
  ] as const)('does not reload when %s', async (_name, state, visibility) => {
    getBogo.mockResolvedValue(state);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: visibility });
    await renderLoaded();

    await wait(5 * 60_000);

    expect(getBogo).toHaveBeenCalledTimes(1);
  });

  it('does not reload for an ad that is already over and never matched (F28)', async () => {
    // The matcher never answers for an ended ad, so its state would never change.
    await renderLoaded('2026-12-16');

    await wait(5 * 60_000);

    expect(getBogo).toHaveBeenCalledTimes(1);
  });

  it('does not reload while the day is not known yet, and starts once it is', async () => {
    let today: string | null = null;
    const view = renderHook(() => useBogo(today));
    await wait(0);
    await wait(60_000);
    expect(getBogo).toHaveBeenCalledTimes(1);

    today = TODAY;
    view.rerender();
    await wait(4_000);
    expect(getBogo).toHaveBeenCalledTimes(2);
  });

  it('stops while the page is hidden and starts again when it is shown', async () => {
    await renderLoaded();
    await wait(4_000);
    expect(getBogo).toHaveBeenCalledTimes(2);

    setVisibility('hidden');
    await wait(20_000);
    expect(getBogo).toHaveBeenCalledTimes(2);

    setVisibility('visible');
    await wait(4_000);
    expect(getBogo).toHaveBeenCalledTimes(3);
  });

  it('a failed reload stops the quiet reloads for good, and the state stays', async () => {
    getBogo
      .mockResolvedValueOnce(unmatched)
      .mockRejectedValueOnce(new api.ApiError('not_signed_in', 'Sign in again'));
    const view = await renderLoaded();

    await wait(4_000);
    expect(view.result.current.status).toBe('error');

    await wait(5 * 60_000);

    expect(getBogo).toHaveBeenCalledTimes(2);
    expect(view.result.current.state).toEqual(unmatched);
  });

  it('stops its timer when the tab is closed', async () => {
    const view = await renderLoaded();
    view.unmount();

    await wait(5 * 60_000);

    expect(getBogo).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('useBogo: changing the ad', () => {
  it('sends the change with the ad id, and holds the state the server answers with', async () => {
    const view = await renderLoaded();
    const next = bogoState(marked(bogoAd(['Publix Hummus', 'Baguette']), ['itm_1']));
    changeBogoItem.mockResolvedValue(next);

    await act(() => view.result.current.change('itm_1', { toBuy: true }));

    expect(changeBogoItem).toHaveBeenCalledWith('itm_1', { adId: 'ad_1', toBuy: true });
    expect(view.result.current.state).toEqual(next);
    expect(getBogo).toHaveBeenCalledTimes(1);
  });

  it('removes an item with the ad id, and holds the state the server answers with', async () => {
    const view = await renderLoaded();
    const next = bogoState(bogoAd(['Baguette']));
    removeBogoItem.mockResolvedValue(next);

    await act(() => view.result.current.remove('itm_1'));

    expect(removeBogoItem).toHaveBeenCalledWith('itm_1', 'ad_1');
    expect(view.result.current.state).toEqual(next);
  });

  it('on ad_replaced loads the new ad, and still rejects so the tab can say so', async () => {
    const view = await renderLoaded();
    const replacement = bogoState(bogoAd(['Salmon'], { id: 'ad_2' }));
    changeBogoItem.mockRejectedValue(new api.ApiError('ad_replaced', 'replaced'));
    getBogo.mockResolvedValue(replacement);

    let failure: unknown;
    await act(async () => {
      failure = await view.result.current.change('itm_1', { toBuy: true }).catch((e: unknown) => e);
    });

    expect(failure).toBeInstanceOf(api.ApiError);
    expect((failure as api.ApiError).code).toBe('ad_replaced');
    expect(getBogo).toHaveBeenCalledTimes(2);
    expect(view.result.current.state).toEqual(replacement);
  });

  it('on any other failure keeps the state as it was and rejects with the error', async () => {
    const view = await renderLoaded();
    changeBogoItem.mockRejectedValue(new api.ApiError('store_unavailable', 'no'));

    let failure: unknown;
    await act(async () => {
      failure = await view.result.current.change('itm_1', { toBuy: true }).catch((e: unknown) => e);
    });

    expect((failure as api.ApiError).code).toBe('store_unavailable');
    expect(view.result.current.state).toEqual(unmatched);
    expect(getBogo).toHaveBeenCalledTimes(1);
  });
});
