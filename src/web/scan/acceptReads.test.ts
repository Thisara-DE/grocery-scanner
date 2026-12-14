import { describe, expect, it } from 'vitest';
import { acceptFrame, START, type AcceptState } from './acceptReads';

const A = '028000033170';
const B = '041220576586';

/** Feeds frames 33 ms apart (about 30 per second) from `from`; returns what was accepted, in order. */
function feed(
  state: AcceptState,
  values: Array<string | null>,
  from = 0,
): { state: AcceptState; accepted: Array<string | null>; end: number } {
  const accepted: Array<string | null> = [];
  let at = from;
  for (const value of values) {
    const result = acceptFrame(state, value, at);
    state = result.state;
    accepted.push(result.accepted);
    at += 33;
  }
  return { state, accepted, end: at };
}

describe('acceptFrame: three reads in a row', () => {
  it('accepts a code on its third frame only', () => {
    const { accepted } = feed(START, [A, A, A, A]);
    expect(accepted).toEqual([null, null, A, null]);
  });

  it('starts again when a different value comes in between', () => {
    const first = feed(START, [A, A, B, A, A]);
    expect(first.accepted).toEqual([null, null, null, null, null]);
    const more = feed(first.state, [A], first.end);
    expect(more.accepted).toEqual([A]);
  });

  it('does not reset the count on a frame with no barcode', () => {
    const { accepted } = feed(START, [A, A, null, A]);
    expect(accepted).toEqual([null, null, null, A]);
  });

  it('clears a half-built candidate after 1500 ms with nothing in view', () => {
    const half = feed(START, [A, A]);
    // The next code arrives exactly 1500 ms after the last frame that held one.
    const lastSeen = half.state.lastSeenAt;
    const next = feed(half.state, [A], lastSeen + 1500);
    expect(next.accepted).toEqual([null]);
    // Only one A has counted since the gap, so two more are needed.
    expect(feed(next.state, [A, A], next.end).accepted).toEqual([null, A]);
  });

  it('keeps a half-built candidate when the gap is just under 1500 ms', () => {
    const half = feed(START, [A, A]);
    const next = feed(half.state, [A], half.state.lastSeenAt + 1499);
    expect(next.accepted).toEqual([A]);
  });
});

describe('acceptFrame: a reported code stays blocked until the view is empty', () => {
  it('keeps A blocked however long it stays in view', () => {
    const first = feed(START, [A, A, A]);
    const long = feed(first.state, Array<string>(300).fill(A), first.end);
    expect(long.accepted.every((value) => value === null)).toBe(true);
  });

  it('still blocks A after 1499 ms with nothing in view', () => {
    const first = feed(START, [A, A, A]);
    const again = feed(first.state, [A, A, A], first.state.lastSeenAt + 1499);
    expect(again.accepted).toEqual([null, null, null]);
  });

  it('accepts A again after 1500 ms with nothing in view', () => {
    const first = feed(START, [A, A, A]);
    // Empty frames fill the gap; they must not move the "last seen" time.
    const gap = feed(first.state, [null, null, null], first.state.lastSeenAt + 500);
    expect(gap.state.lastSeenAt).toBe(first.state.lastSeenAt);
    const again = feed(gap.state, [A, A, A], first.state.lastSeenAt + 1500);
    expect(again.accepted).toEqual([null, null, A]);
  });

  it('reports B after A, then not A again when nothing was empty in between', () => {
    const first = feed(START, [A, A, A]);
    const second = feed(first.state, [B, B, B], first.end);
    expect(second.accepted).toEqual([null, null, B]);
    const third = feed(second.state, [A, A, A], second.end);
    expect(third.accepted).toEqual([null, null, null]);
  });

  it('reports A once when A, B, A pass with no empty gap', () => {
    // Two packages in view at once, or one sliding past another: A is already reported.
    const first = feed(START, [A, A, A]);
    const rest = feed(first.state, [B, A, B, A, B, A, A, A], first.end);
    expect(rest.accepted.filter((value) => value === A)).toEqual([]);
  });
});
