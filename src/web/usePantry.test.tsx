import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addCommand } from '../domain/test-helpers';
import * as api from './api';
import { snapshotFrom } from './test-snapshot';
import { PantryProvider, usePantry } from './usePantry';

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getPantry: vi.fn(),
}));

const getPantry = vi.mocked(api.getPantry);

function Probe() {
  const { snapshot, apply } = usePantry();
  return (
    <>
      <p>Revision {snapshot?.revision ?? 'none'}</p>
      <button onClick={() => apply(snapshotFrom([addCommand(1), addCommand(2)]))}>Apply</button>
    </>
  );
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  // Only the clock is faked: promises and Testing Library's polling keep running normally.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 8, 14, 0, 0));
  getPantry.mockReset().mockResolvedValue(snapshotFrom([addCommand(1)]));
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'visibilityState');
});

async function renderLoaded() {
  render(
    <PantryProvider>
      <Probe />
    </PantryProvider>,
  );
  await screen.findByText('Revision 1');
  expect(getPantry).toHaveBeenCalledTimes(1);
}

const secondsLater = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);

describe('PantryProvider: refresh when the page becomes visible', () => {
  it('loads the pantry again when the page comes back after 30 seconds or more', async () => {
    await renderLoaded();
    setVisibility('hidden');
    secondsLater(31);

    setVisibility('visible');

    await vi.waitFor(() => expect(getPantry).toHaveBeenCalledTimes(2));
  });

  it('does nothing when the page comes back within 30 seconds of the last load', async () => {
    await renderLoaded();
    secondsLater(29);

    setVisibility('visible');

    expect(getPantry).toHaveBeenCalledTimes(1);
  });

  it('does nothing while the page is being hidden', async () => {
    await renderLoaded();
    secondsLater(60);

    setVisibility('hidden');

    expect(getPantry).toHaveBeenCalledTimes(1);
  });

  it('refreshes at most once per 30 seconds, however often the page comes back', async () => {
    await renderLoaded();
    secondsLater(31);
    setVisibility('visible');
    await vi.waitFor(() => expect(getPantry).toHaveBeenCalledTimes(2));

    secondsLater(10);
    setVisibility('visible');
    expect(getPantry).toHaveBeenCalledTimes(2);

    secondsLater(21);
    setVisibility('visible');
    await vi.waitFor(() => expect(getPantry).toHaveBeenCalledTimes(3));
  });

  it('counts a snapshot applied from an operation as a fresh load', async () => {
    await renderLoaded();
    secondsLater(40);
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await screen.findByText('Revision 2');

    secondsLater(10);
    setVisibility('visible');

    expect(getPantry).toHaveBeenCalledTimes(1);
  });

  it('stops listening when the provider goes away', async () => {
    render(
      <PantryProvider>
        <Probe />
      </PantryProvider>,
    ).unmount();
    getPantry.mockClear();
    secondsLater(60);

    setVisibility('visible');

    expect(getPantry).not.toHaveBeenCalled();
  });
});
