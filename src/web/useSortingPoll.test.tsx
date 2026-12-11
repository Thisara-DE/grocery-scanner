import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addCommand, prd, setCategoryCommand } from '../domain/test-helpers';
import type { PantrySnapshot, SortingStatus } from '../server/service';
import * as api from './api';
import { snapshotFrom } from './test-snapshot';
import { PantryProvider, usePantry } from './usePantry';
import { useSortingPoll } from './useSortingPoll';

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getPantry: vi.fn(),
}));

const getPantry = vi.mocked(api.getPantry);

const working: SortingStatus = { state: 'working', gaveUp: [] };

/** One chickpeas product with no type, or with one once `sorted` is true. */
function pantry(sorting: SortingStatus, sorted = false): PantrySnapshot {
  return snapshotFrom(
    [
      addCommand(1),
      ...(sorted ? [setCategoryCommand(2, prd(1), 'Pulses', 'derived_estimate')] : []),
    ],
    '2026-12-08',
    sorting,
  );
}

function Probe() {
  const { snapshot, status } = usePantry();
  useSortingPoll();
  return (
    <>
      <p>Status {status}</p>
      {snapshot?.products.map((product) => (
        <p key={product.product_id}>{product.name}</p>
      ))}
    </>
  );
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

/**
 * Moves the fake clock on a second at a time, each step inside its own act, so React draws the
 * page between ticks as it does in a browser. One big act would hold every update back until
 * the end and hide a hook that restarts itself on every new snapshot.
 */
async function wait(ms: number) {
  for (let left = ms; left > 0; left -= 1_000) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(left, 1_000));
    });
  }
  if (ms === 0) await act(async () => vi.advanceTimersByTimeAsync(0));
}

async function renderLoaded() {
  render(
    <PantryProvider>
      <Probe />
    </PantryProvider>,
  );
  await wait(0);
  expect(screen.getByText('Status ready')).toBeInTheDocument();
  expect(getPantry).toHaveBeenCalledTimes(1);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 8, 14, 0, 0));
  getPantry.mockReset().mockResolvedValue(pantry(working));
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'visibilityState');
});

describe('useSortingPoll', () => {
  it('reloads every 4 seconds while a product is being sorted, and stops when it gets its type', async () => {
    getPantry
      .mockResolvedValueOnce(pantry(working))
      .mockResolvedValueOnce(pantry(working))
      .mockResolvedValueOnce(pantry(working, true));
    await renderLoaded();

    await wait(3_999);
    expect(getPantry).toHaveBeenCalledTimes(1);
    await wait(1);
    expect(getPantry).toHaveBeenCalledTimes(2);
    await wait(4_000);
    expect(getPantry).toHaveBeenCalledTimes(3); // this answer carries the type

    await wait(5 * 60_000);
    expect(getPantry).toHaveBeenCalledTimes(3);
  });

  it('slows to every 30 seconds after 2 minutes', async () => {
    await renderLoaded();

    await wait(120_000);
    expect(getPantry).toHaveBeenCalledTimes(31); // the first load, then 30 reloads 4 s apart

    await wait(29_999);
    expect(getPantry).toHaveBeenCalledTimes(31);
    await wait(1);
    expect(getPantry).toHaveBeenCalledTimes(32);
    await wait(30_000);
    expect(getPantry).toHaveBeenCalledTimes(33);
  });

  it('keeps the 2 minutes running across reloads instead of starting them again', async () => {
    // Each answer is a new snapshot. If every answer restarted the fast phase, 2 minutes
    // would never pass and the page would reload every 4 seconds for as long as it is open.
    getPantry.mockImplementation(() => Promise.resolve(pantry(working)));
    await renderLoaded();

    await wait(10 * 60_000);

    // 30 fast reloads in the first 2 minutes, then one every 30 seconds for 8 minutes.
    expect(getPantry).toHaveBeenCalledTimes(1 + 30 + 16);
  });

  it.each([
    ['sorting is off', pantry({ state: 'off', gaveUp: [] }), 'visible'],
    ['sorting is paused', pantry({ state: 'paused', gaveUp: [] }), 'visible'],
    [
      'the only unsorted product was given up',
      pantry({ state: 'working', gaveUp: [prd(1)] }),
      'visible',
    ],
    ['the product already has its type', pantry(working, true), 'visible'],
    ['the page is hidden', pantry(working), 'hidden'],
  ] as const)('does not reload when %s', async (_name, snapshot, visibility) => {
    getPantry.mockResolvedValue(snapshot);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: visibility });
    await renderLoaded();

    await wait(5 * 60_000);

    expect(getPantry).toHaveBeenCalledTimes(1);
  });

  it('stops while the page is hidden and starts again when it is shown', async () => {
    await renderLoaded();
    await wait(4_000);
    expect(getPantry).toHaveBeenCalledTimes(2);

    setVisibility('hidden');
    await wait(20_000);
    expect(getPantry).toHaveBeenCalledTimes(2);

    setVisibility('visible');
    await wait(4_000);
    expect(getPantry).toHaveBeenCalledTimes(3);
  });

  it('a failed reload stops the quiet reloads for good, and the rows stay', async () => {
    getPantry
      .mockResolvedValueOnce(pantry(working))
      .mockRejectedValueOnce(new api.ApiError('not_signed_in', 'Sign in again'));
    await renderLoaded();

    await wait(4_000);
    expect(screen.getByText('Status error')).toBeInTheDocument();
    expect(getPantry).toHaveBeenCalledTimes(2);

    await wait(5 * 60_000);

    expect(getPantry).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Chickpeas')).toBeInTheDocument();
  });

  it('stops its timer when the page is closed', async () => {
    const view = render(
      <PantryProvider>
        <Probe />
      </PantryProvider>,
    );
    await wait(0);
    view.unmount();

    await wait(5 * 60_000);

    expect(getPantry).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
