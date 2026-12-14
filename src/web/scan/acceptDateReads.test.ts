import { describe, expect, it } from 'vitest';
import { acceptDateRead, DATE_START, type DateAcceptState } from './acceptDateReads';
import type { LabelReading } from './labelDate';

/** A reading of one month; `month` tells two readings apart. */
function reading(month: string, text = `BEST BY ${month}`): LabelReading {
  return {
    candidates: [{ kind: 'best_before', precision: 'month', normalizedDate: `2027-${month}` }],
    text,
  };
}

const A = reading('06');
const B = reading('07');

/** Feeds reads in order; returns what each one accepted. */
function feed(reads: Array<LabelReading | null>): Array<LabelReading | null> {
  let state: DateAcceptState = DATE_START;
  return reads.map((read) => {
    const result = acceptDateRead(state, read);
    state = result.state;
    return result.accepted;
  });
}

describe('acceptDateRead', () => {
  it('accepts a date on its second read in a row, and returns that reading', () => {
    expect(feed([A, A])).toEqual([null, A]);
  });

  it('does not accept a first read', () => {
    expect(feed([A])).toEqual([null]);
  });

  it('is not reset by a read that found no date', () => {
    expect(feed([A, null, A])).toEqual([null, null, A]);
  });

  it('never accepts two dates that keep taking turns', () => {
    expect(feed([A, B, A, B])).toEqual([null, null, null, null]);
  });

  it('counts afresh from a changed date: A, B, B accepts B', () => {
    expect(feed([A, B, B])).toEqual([null, null, B]);
  });

  it('starts again after an accept, so A, A, A accepts once and the third is a count of one', () => {
    const results = feed([A, A, A]);
    expect(results).toEqual([null, A, null]);

    const afterAccept = acceptDateRead(acceptDateRead(DATE_START, A).state, A).state;
    expect(afterAccept).toEqual(DATE_START);
    expect(acceptDateRead(afterAccept, A).state.count).toBe(1);
  });

  it('counts two readings with the same candidates as the same, whatever their text', () => {
    const noisy = reading('06', 'BEST  BY\nJUN 2027 LOT 4');
    expect(feed([A, noisy])).toEqual([null, noisy]);
  });

  it('does not change the state it is given', () => {
    const state: DateAcceptState = { candidate: 'x', count: 1 };
    const copy = { ...state };
    acceptDateRead(state, A);
    acceptDateRead(state, null);
    expect(state).toEqual(copy);
    expect(DATE_START).toEqual({ candidate: '', count: 0 });
  });
});
