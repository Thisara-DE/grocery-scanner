import { describe, expect, it, vi } from 'vitest';
import { handleAccessLost } from './accessLost';

/** A fake `window.location` that records where the page was sent, and a sign-out that resolves (true: it worked). */
function fakes(pathname: string) {
  const assign = vi.fn();
  const signOutNow = vi.fn(() => Promise.resolve(true));
  return { location: { pathname, assign }, assign, signOutNow };
}

describe('handleAccessLost', () => {
  it('sends a signed-out visitor to the sign-in page', () => {
    const { location, assign, signOutNow } = fakes('/');

    handleAccessLost('not_signed_in', location, signOutNow);

    expect(assign).toHaveBeenCalledExactlyOnceWith('/signin');
    expect(signOutNow).not.toHaveBeenCalled();
  });

  it('signs out a stranger first, then sends them to the sign-in page with the reason', async () => {
    const { location, assign, signOutNow } = fakes('/add');

    handleAccessLost('not_in_household', location, signOutNow);

    // The page moves only after the sign-out has finished, or the move could cancel the request.
    expect(signOutNow).toHaveBeenCalledOnce();
    expect(assign).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(assign).toHaveBeenCalledExactlyOnceWith('/signin?error=not_in_household'),
    );
  });

  it('still sends a stranger away when the sign-out did not work', async () => {
    const { location, assign } = fakes('/add');
    const signOutNow = vi.fn(() => Promise.resolve(false));

    handleAccessLost('not_in_household', location, signOutNow);

    await vi.waitFor(() =>
      expect(assign).toHaveBeenCalledExactlyOnceWith('/signin?error=not_in_household'),
    );
  });

  it.each(['not_signed_in', 'not_in_household'] as const)(
    'does nothing on /signin for %s, which stops a redirect loop',
    (code) => {
      const { location, assign, signOutNow } = fakes('/signin');

      handleAccessLost(code, location, signOutNow);

      expect(assign).not.toHaveBeenCalled();
      expect(signOutNow).not.toHaveBeenCalled();
    },
  );
});
