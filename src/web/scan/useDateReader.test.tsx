import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TextLine, TextReader } from './textReader';
import { MAX_FAILED_FRAMES, IDLE_STOP_MS } from './useCameraReader';
import { READ_GAP_MS, SLOW_MS, useDateReader, type DateReaderOptions } from './useDateReader';

const TODAY = '2026-12-14';
const BEST_BY: TextLine[] = [{ text: 'BEST BY JUN 2027', confidence: 90 }];
const NOTHING: TextLine[] = [{ text: 'KEEP REFRIGERATED', confidence: 90 }];

/** What the fake reader returns next; a test changes it between reads. */
let lines: TextLine[];
let reader: TextReader & { read: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
let load: ReturnType<typeof vi.fn<() => Promise<TextReader>>>;
let vibrate: ReturnType<typeof vi.fn>;

function setUp() {
  lines = BEST_BY;
  reader = {
    read: vi.fn(() => Promise.resolve(lines)),
    close: vi.fn(() => Promise.resolve()),
  };
  load = vi.fn(() => Promise.resolve(reader));
}

type Props = Partial<DateReaderOptions>;

/** Runs the fake clock; every promise the hook waits for settles on the way. */
async function run(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** The page: a video element ref and the options a screen would pass, each test overriding some. */
async function mount(initial: Props = {}) {
  const callbacks = { onReading: vi.fn(), onLines: vi.fn(), onIdle: vi.fn() };
  // One ref object for every render, as a real useRef gives.
  const videoRef = { current: document.createElement('video') };
  const hook = renderHook(
    (props: Props) =>
      useDateReader({
        videoRef,
        cameraLive: true,
        active: true,
        today: TODAY,
        load,
        ...callbacks,
        ...props,
      }),
    { initialProps: initial },
  );
  await run(0); // The reader loads, and React shows it.
  return { ...hook, ...callbacks };
}

beforeEach(() => {
  vi.useFakeTimers();
  setUp();
  vibrate = vi.fn();
  Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrate });
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'vibrate');
});

describe('useDateReader status', () => {
  it('is loading until the reader has loaded, then reading', async () => {
    let finish: (loaded: TextReader) => void = () => {};
    load.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const { result } = await mount();
    expect(result.current).toBe('loading');

    await act(async () => finish(reader));
    expect(result.current).toBe('reading');
  });

  it('is off while not active, or while the camera is not live', async () => {
    const { result, rerender } = await mount({ active: false });
    await run(10);
    expect(result.current).toBe('off');

    rerender({ active: true, cameraLive: false });
    expect(result.current).toBe('off');

    rerender({ active: true, cameraLive: true });
    expect(result.current).toBe('reading');
  });

  it('loads the reader once on mount, even when not active, and closes it on unmount', async () => {
    const { unmount } = await mount({ active: false });
    await run(10);
    expect(load).toHaveBeenCalledTimes(1);
    expect(reader.read).not.toHaveBeenCalled();

    unmount();
    expect(reader.close).toHaveBeenCalledTimes(1);
  });

  it('closes a reader that finished loading after the screen was gone', async () => {
    let finish: (loaded: TextReader) => void = () => {};
    load.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const { unmount } = await mount();
    unmount();

    await act(async () => finish(reader));
    expect(reader.close).toHaveBeenCalledTimes(1);
  });

  it('loads nothing and stays off when there is no load function', async () => {
    const { result } = await mount({ load: null });
    await run(1000);
    expect(load).not.toHaveBeenCalled();
    expect(reader.read).not.toHaveBeenCalled();
    expect(result.current).toBe('off');
  });

  it('is unavailable when the reader cannot be loaded, and never reads', async () => {
    load.mockRejectedValueOnce(new Error('offline'));
    const { result } = await mount();
    await run(1000);
    expect(result.current).toBe('unavailable');
    expect(reader.read).not.toHaveBeenCalled();
  });

  it('is slow after SLOW_MS with nothing accepted', async () => {
    lines = NOTHING;
    const { result } = await mount();
    await run(SLOW_MS - 100);
    expect(result.current).toBe('reading');
    await run(200);
    expect(result.current).toBe('slow');
  });
});

describe('useDateReader reads', () => {
  it('reports a date after two reads agree, and buzzes once', async () => {
    const { onReading } = await mount();
    await run(10);
    expect(onReading).not.toHaveBeenCalled();

    await run(READ_GAP_MS);
    expect(onReading).toHaveBeenCalledTimes(1);
    expect(onReading.mock.calls[0]?.[0].candidates).toEqual([
      { kind: 'best_before', precision: 'month', normalizedDate: '2027-06' },
    ]);
    expect(vibrate).toHaveBeenCalledWith(80);

    // The count starts again, so the next two reads give the next report.
    await run(READ_GAP_MS * 2);
    expect(onReading).toHaveBeenCalledTimes(2);
  });

  it('passes every read to onLines, with null when the rules found nothing', async () => {
    lines = NOTHING;
    const { onLines } = await mount();
    await run(10);
    expect(onLines).toHaveBeenLastCalledWith(NOTHING, null);

    lines = BEST_BY;
    await run(READ_GAP_MS);
    expect(onLines).toHaveBeenCalledTimes(2);
    const [seen, reading] = onLines.mock.calls[1] ?? [];
    expect(seen).toBe(BEST_BY);
    expect(reading?.text).toContain('BEST BY JUN 2027');
  });

  it('gives a read that finishes after active turned false to nobody', async () => {
    let finish: (read: TextLine[]) => void = () => {};
    reader.read.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const { onReading, onLines, rerender } = await mount();
    await run(10);

    rerender({ active: false });
    await act(async () => finish(BEST_BY));
    await run(1000);

    expect(onLines).not.toHaveBeenCalled();
    expect(onReading).not.toHaveBeenCalled();
    expect(reader.read).toHaveBeenCalledTimes(1);
  });

  it('starts counting again after going inactive and active', async () => {
    const { onReading, rerender } = await mount();
    await run(10); // One read of the date: not yet enough.

    rerender({ active: false });
    rerender({ active: true });
    await run(10); // The first read of the new run: still one, not two.
    expect(onReading).not.toHaveBeenCalled();

    await run(READ_GAP_MS);
    expect(onReading).toHaveBeenCalledTimes(1);
  });

  it('counts a read that fails as an empty read', async () => {
    reader.read.mockRejectedValueOnce(new Error('no picture yet'));
    const { onLines, result } = await mount();
    await run(10);
    expect(onLines).toHaveBeenCalledWith([], null);
    expect(result.current).toBe('reading');
  });

  it('is unavailable after MAX_FAILED_FRAMES failed reads in a row', async () => {
    reader.read.mockRejectedValue(new Error('broken'));
    const { result } = await mount();
    // The reads fall at 0, 150, 300 ms and so on: this is just after the 29th.
    await run(READ_GAP_MS * (MAX_FAILED_FRAMES - 2) + 10);
    expect(reader.read).toHaveBeenCalledTimes(MAX_FAILED_FRAMES - 1);
    expect(result.current).toBe('reading');
    await run(READ_GAP_MS);
    expect(result.current).toBe('unavailable');

    const calls = reader.read.mock.calls.length;
    await run(READ_GAP_MS * 5);
    expect(reader.read).toHaveBeenCalledTimes(calls);
  });

  it('forgives failures that are not in a row', async () => {
    let n = 0;
    reader.read.mockImplementation(() =>
      ++n % 2 === 0 ? Promise.resolve(NOTHING) : Promise.reject(new Error('blink')),
    );
    const { result } = await mount();
    await run(READ_GAP_MS * MAX_FAILED_FRAMES * 3);
    expect(result.current).not.toBe('unavailable');
  });

  it('runs one read at a time, at least READ_GAP_MS apart', async () => {
    const starts: number[] = [];
    let finish: (read: TextLine[]) => void = () => {};
    reader.read.mockImplementation(() => {
      starts.push(Date.now());
      return new Promise((resolve) => (finish = resolve));
    });
    await mount();
    await run(1000);
    // The first read is still unfinished, so no second one has begun.
    expect(starts).toHaveLength(1);

    await act(async () => finish(NOTHING));
    await run(READ_GAP_MS - 1);
    expect(starts).toHaveLength(1);
    await run(1);
    expect(starts).toHaveLength(2);
    expect((starts[1] ?? 0) - (starts[0] ?? 0)).toBeGreaterThanOrEqual(READ_GAP_MS);
  });
});

describe('useDateReader idle', () => {
  it('calls onIdle once after IDLE_STOP_MS of reading with nothing accepted', async () => {
    lines = NOTHING;
    const { onIdle } = await mount();
    await run(IDLE_STOP_MS - 100);
    expect(onIdle).not.toHaveBeenCalled();
    await run(200);
    expect(onIdle).toHaveBeenCalledTimes(1);
    await run(IDLE_STOP_MS);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('does not count an accepted date as idle time', async () => {
    const { onIdle, onReading } = await mount();
    // A date every 300 ms or so keeps it going well past the minute.
    await run(IDLE_STOP_MS + 5000);
    expect(onReading).toHaveBeenCalled();
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('starts both clocks again whenever reading starts again', async () => {
    lines = NOTHING;
    const { result, onIdle, rerender } = await mount();
    await run(IDLE_STOP_MS + 10);
    expect(onIdle).toHaveBeenCalledTimes(1);
    expect(result.current).toBe('slow');

    // The page stopped the camera; Start camera makes it live again.
    rerender({ cameraLive: false });
    expect(result.current).toBe('off');
    rerender({ cameraLive: true });
    expect(result.current).toBe('reading');

    await run(IDLE_STOP_MS - 100);
    expect(onIdle).toHaveBeenCalledTimes(1);
    await run(200);
    expect(onIdle).toHaveBeenCalledTimes(2);
  });

  it('does not count time spent not active', async () => {
    lines = NOTHING;
    const { onIdle, rerender } = await mount();
    await run(IDLE_STOP_MS - 1000);
    rerender({ active: false });
    await run(IDLE_STOP_MS * 2);
    rerender({ active: true });
    await run(IDLE_STOP_MS - 1000);
    expect(onIdle).not.toHaveBeenCalled();
  });
});
