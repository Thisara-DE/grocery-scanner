// When does a printed date read from live video count? The camera reads label text many times a
// second, and a single read can be wrong (a smudge, a blur). A date is offered only when two reads
// in a row agree. This mirrors the barcode rule in acceptReads.ts, but is simpler: no clock, and no
// list of dates already reported. It is pure (no React, no camera).

import type { LabelReading } from './labelDate';

/** The same dates must be read this many times in a row, so one stray misread never counts. */
const NEEDED_IN_A_ROW = 2;

export interface DateAcceptState {
  /** The reading being counted, as a key of its candidates; empty before the first read. */
  candidate: string;
  /** How many reads in a row have read `candidate`. */
  count: number;
}

export const DATE_START: DateAcceptState = { candidate: '', count: 0 };

/** Two readings are the same when their candidates are equal; the text around them may differ. */
function keyOf(reading: LabelReading): string {
  return JSON.stringify(reading.candidates);
}

/**
 * Takes one read. `reading` is its result, or null when it found no date. Returns the new state and
 * the reading to offer, if this read completes a match. Never changes `state`.
 */
export function acceptDateRead(
  state: DateAcceptState,
  reading: LabelReading | null,
): { state: DateAcceptState; accepted: LabelReading | null } {
  // A read with no date changes nothing: a blur between two good reads must not reset the count.
  if (reading === null) return { state, accepted: null };

  const key = keyOf(reading);
  const count = key === state.candidate ? state.count + 1 : 1;

  if (count >= NEEDED_IN_A_ROW) return { state: DATE_START, accepted: reading };
  return { state: { candidate: key, count }, accepted: null };
}
