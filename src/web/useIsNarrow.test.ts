import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useIsNarrow } from './useIsNarrow';

/** A stand-in for window.matchMedia whose answer a test can change. */
function fakeMatchMedia(initial: boolean) {
  const listeners = new Set<() => void>();
  let matches = initial;
  const matchMedia = vi.fn((query: string) => ({
    media: query,
    get matches() {
      return matches;
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  vi.stubGlobal('matchMedia', matchMedia);
  return {
    matchMedia,
    set(next: boolean) {
      matches = next;
      listeners.forEach((listener) => listener());
    },
  };
}

describe('useIsNarrow', () => {
  it('says not narrow when the browser has no matchMedia (jsdom)', () => {
    const { result } = renderHook(() => useIsNarrow());

    expect(result.current).toBe(false);
  });

  it('asks about screens under 640px', () => {
    const { matchMedia } = fakeMatchMedia(true);

    const { result } = renderHook(() => useIsNarrow());

    expect(result.current).toBe(true);
    expect(matchMedia).toHaveBeenCalledWith('(max-width: 639px)');
  });

  it('follows the screen when it is resized', () => {
    const media = fakeMatchMedia(false);
    const { result } = renderHook(() => useIsNarrow());
    expect(result.current).toBe(false);

    act(() => media.set(true));

    expect(result.current).toBe(true);
  });
});
