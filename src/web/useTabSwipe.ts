// Changes tab on a sideways swipe that starts on the tab bar or anywhere below it, empty space
// under a short tab included; the lines above the bar (header, search box) are left out. Moves
// one tab at a time and stops at the first and last, and does nothing while the page holds the tab
// (HOLDS_TAB: an ad upload under way).

import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { tabPathAfter } from './components/Tabs';
import { ignoresSwipe, swipeStep, tabIsHeld, type TouchPoint } from './tabSwipe';

/** `tabBar`: the tab bar; while it is not drawn (the pantry still loading), swipes do nothing. */
export function useTabSwipe(tabBar: RefObject<HTMLElement | null>): void {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  // The listeners are added once; they read the current address and navigate through this.
  const latest = useRef({ pathname, navigate });
  useEffect(() => {
    latest.current = { pathname, navigate };
  });

  useEffect(() => {
    // Where the current one-finger touch began; null when there is none, or it is not ours.
    let start: TouchPoint | null = null;

    function onTouchStart(event: TouchEvent) {
      start = null;
      const touch = event.touches[0];
      const bar = tabBar.current;
      if (event.touches.length !== 1 || touch === undefined || bar === null) return;
      if (tabIsHeld(document)) return;
      if (touch.clientY < bar.getBoundingClientRect().top) return;
      if (event.target instanceof Element && ignoresSwipe(event.target, document.body)) return;
      start = { x: touch.clientX, y: touch.clientY, t: event.timeStamp };
    }

    function onTouchEnd(event: TouchEvent) {
      const from = start;
      start = null;
      const touch = event.changedTouches[0];
      // Another finger still down (it landed mid-swipe): not a swipe.
      if (from === null || touch === undefined || event.touches.length > 0) return;
      const step = swipeStep(
        from,
        { x: touch.clientX, y: touch.clientY, t: event.timeStamp },
        window.innerWidth,
      );
      const to = step === 0 ? null : tabPathAfter(latest.current.pathname, step);
      if (to !== null) void latest.current.navigate(to);
    }

    function onTouchCancel() {
      start = null;
    }

    // Passive: these only watch, so scrolling never waits on them.
    const options = { passive: true };
    document.addEventListener('touchstart', onTouchStart, options);
    document.addEventListener('touchend', onTouchEnd, options);
    document.addEventListener('touchcancel', onTouchCancel, options);
    return () => {
      document.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('touchend', onTouchEnd);
      document.removeEventListener('touchcancel', onTouchCancel);
    };
  }, [tabBar]);
}
