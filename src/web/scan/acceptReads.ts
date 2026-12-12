// When does a code read from live video count as one real scan? A camera reads the same barcode
// about thirty times a second, and now and then misreads or sees a second package. This rule turns
// that stream into single scans. It is pure (no clock, no React): the caller passes the time in.

/** The same value must be read in this many frames in a row, so one stray misread never counts. */
const NEEDED_IN_A_ROW = 3;
/** Nothing in view for this long (ms) means the package is gone, so the same code may count again. */
export const GONE_MS = 1500;

export interface AcceptState {
  /** The value being counted; empty before the first read. */
  candidate: string;
  /** How many frames in a row have read `candidate`. */
  count: number;
  /** Codes already reported, blocked until the view has been empty for GONE_MS. */
  blocked: string[];
  /** When a frame last held any barcode (ms); empty frames never move it. */
  lastSeenAt: number;
}

export const START: AcceptState = { candidate: '', count: 0, blocked: [], lastSeenAt: 0 };

/**
 * Takes one video frame. `value` is the code read in it, or null for a frame with no barcode.
 * `at` is the frame's time in ms. Returns the new state and the code to report, if this frame
 * completes a scan. Never changes `state`.
 */
export function acceptFrame(
  state: AcceptState,
  value: string | null,
  at: number,
): { state: AcceptState; accepted: string | null } {
  // An empty frame changes nothing: it neither breaks the count nor counts as "still there".
  // The gap it is part of is judged when the next barcode shows up.
  if (value === null) return { state, accepted: null };

  // Any barcode, reported or not, proves something is still in view, so only a real gap clears
  // what we remember. That is why A, B, A with no gap reports A once.
  const gone = at - state.lastSeenAt >= GONE_MS;
  const blocked = gone ? [] : state.blocked;
  const previous = gone ? { candidate: '', count: 0 } : state;

  const count = value === previous.candidate ? previous.count + 1 : 1;

  if (count >= NEEDED_IN_A_ROW && !blocked.includes(value)) {
    // Reported: block it, and start counting afresh.
    return {
      state: { candidate: '', count: 0, blocked: [...blocked, value], lastSeenAt: at },
      accepted: value,
    };
  }
  return { state: { candidate: value, count, blocked, lastSeenAt: at }, accepted: null };
}
