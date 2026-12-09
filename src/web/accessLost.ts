// What the browser does when the server says this person may no longer use the pantry. It is a
// plain function (the real window.location and signOut are passed in by main.tsx) so it can be
// tested without a browser.

import type { AccessLostCode } from './api';

export function handleAccessLost(
  code: AccessLostCode,
  location: Pick<Location, 'pathname' | 'assign'>,
  signOutNow: () => Promise<boolean>,
): void {
  // The sign-in page also loads the pantry and gets a 401 there. Moving to /signin from /signin
  // would reload the page, get a 401 again, and so on forever.
  if (location.pathname === '/signin') return;

  if (code === 'not_signed_in') {
    location.assign('/signin');
    return;
  }

  // A Google account outside the household: end its session so "Try another account" starts
  // clean, and only then leave the page (leaving first could cancel the sign-out request).
  // signOut never rejects, so the move always happens. Whether it worked is ignored here: the
  // person is leaving either way, and a stranger can still do nothing without a household email.
  void signOutNow().then(() => location.assign('/signin?error=not_in_household'));
}
