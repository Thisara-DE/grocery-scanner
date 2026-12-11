// Is the screen narrower than 640px (a phone)? The stock table turns into cards at the same
// width in CSS; this hook lets the filter bar swap its buttons for dropdowns to match.

import { useSyncExternalStore } from 'react';

// One less than the 640px where the CSS switches back to a table, so the two never both apply.
const NARROW = '(max-width: 639px)';

function subscribe(onChange: () => void): () => void {
  // A browser without matchMedia (and jsdom, in tests) has nothing to listen to.
  if (typeof window.matchMedia !== 'function') return () => undefined;
  const query = window.matchMedia(NARROW);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

function getSnapshot(): boolean {
  // No matchMedia means "not narrow": the wide layout works everywhere.
  return typeof window.matchMedia === 'function' && window.matchMedia(NARROW).matches;
}

export function useIsNarrow(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
