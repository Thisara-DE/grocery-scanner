// Swiping sideways to change tab: the rules for what counts as a swipe. Kept apart from React
// so each rule can be tested on its own; useTabSwipe wires them to touch events.

/** How far the finger must travel sideways, in CSS pixels. */
const MIN_DISTANCE = 60;
/** Sideways travel must be at least this many times the up/down travel, so a scroll never counts. */
const SIDEWAYS_RATIO = 2;
/** A longer touch is a slow drag (reading, selecting), not a swipe. */
const MAX_DURATION_MS = 1000;
/** Touches that start this close to the screen's side belong to the phone's own back gesture. */
const EDGE = 24;

export interface TouchPoint {
  x: number;
  y: number;
  /** When, in milliseconds (any clock, as long as start and end use the same one). */
  t: number;
}

/**
 * Which way a touch from `start` to `end` moves the tabs: 1 for the next tab (the finger moved
 * left), -1 for the previous one (it moved right), 0 when it is not a swipe.
 */
export function swipeStep(start: TouchPoint, end: TouchPoint, viewportWidth: number): -1 | 0 | 1 {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (start.x < EDGE || start.x > viewportWidth - EDGE) return 0;
  if (end.t - start.t > MAX_DURATION_MS) return 0;
  if (Math.abs(dx) < MIN_DISTANCE) return 0;
  if (Math.abs(dx) < SIDEWAYS_RATIO * Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}

/**
 * True when a touch that starts on `target` belongs to something else: a text box or list (where
 * a drag moves the cursor), or a box that scrolls sideways (the wide stock table). Looks from
 * `target` up to `boundary`, the swipe area, and no further.
 */
export function ignoresSwipe(target: Element, boundary: Element): boolean {
  if (target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) {
    return true;
  }
  for (let el: Element | null = target; el !== null && el !== boundary; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth) {
      const { overflowX } = getComputedStyle(el);
      if (overflowX === 'auto' || overflowX === 'scroll') return true;
    }
  }
  return false;
}

/**
 * Spread on an element whose state is lost when its tab is left (the open ad upload): while it is
 * on the page, a swipe never changes tab, wherever it starts. Tapping a tab still works, since
 * that is never an accident.
 */
export const HOLDS_TAB = { 'data-holds-tab': '' } as const;

/** True while something on the page carries HOLDS_TAB. */
export function tabIsHeld(doc: Document): boolean {
  return doc.querySelector('[data-holds-tab]') !== null;
}
