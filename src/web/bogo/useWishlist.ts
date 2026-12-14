// Holds the household wishlist for the Publix BOGO tab, and keeps it fresh while a check is due.
//
// While the server is checking a new ad against the wishlist (see `isCheckPending`) it reloads
// quietly every 4 seconds for the first 2 minutes, then every 30 seconds, so "Checking…" turns into
// an answer without anyone pressing Refresh. It follows useBogo.ts: the same timing, the same
// reasons, the same ways to stop.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { BogoAd } from '../../domain/bogo';
import { wishesToCheck } from '../../domain/wishlist';
import type { WishlistState } from '../../server/wishlist-routes';
import { addWish, ApiError, dismissWishlistNotice, getWishlist, removeWish } from '../api';

const FAST_MS = 4_000;
const SLOW_MS = 30_000;
const FAST_PHASE_MS = 2 * 60_000;

export interface WishlistContextValue {
  /** The latest state we have. After a failed reload this is still the last good one. */
  state: WishlistState | null;
  /** 'error' means the latest load failed; `state` may still hold older data. */
  status: 'loading' | 'ready' | 'error';
  /** The code of the latest load failure (see messages.ts), or null when the last load worked. */
  errorCode: string | null;
  /** Loads the wishlist again. Never rejects: a failure sets `status` and `errorCode`. */
  reload: () => Promise<void>;
  /** Adds a wish. Rejects with the ApiError when the server refuses; the state stays as it was. */
  add: (text: string) => Promise<void>;
  /** Takes a wish off. Rejects with the ApiError when the server refuses. */
  remove: (wishId: string) => Promise<void>;
  /** Clears the "started again" notice. Rejects with the ApiError when the server refuses. */
  dismissNotice: () => Promise<void>;
}

/** A check is honestly pending: the server will answer some wish for this ad, and has not yet. */
function isCheckPending(state: WishlistState | null, ad: BogoAd | null, today: string | null) {
  return (
    state !== null &&
    state.available &&
    state.checking === 'on' &&
    ad !== null &&
    today !== null &&
    state.wishlist.gaveUpAdId !== ad.id &&
    wishesToCheck(state.wishlist, ad, today).length > 0
  );
}

/**
 * `ad` is the saved ad (useBogo's state.ad) and `today` the pantry's day; both may be null.
 * The hook reloads on useBogo's timing while a check is honestly pending: state.available,
 * state.checking === 'on', ad not null, list.gaveUpAdId !== ad.id, and
 * wishesToCheck(list, ad, today).length > 0.
 */
export function useWishlist(ad: BogoAd | null, today: string | null): WishlistContextValue {
  const [state, setState] = useState<WishlistState | null>(null);
  const [status, setStatus] = useState<WishlistContextValue['status']>('loading');
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');

  // Counts every load and every apply(). A load that finishes after a newer one has started (or
  // after a change was applied) is out of date, and its answer is dropped instead of overwriting.
  const latest = useRef(0);

  const apply = useCallback((next: WishlistState) => {
    latest.current += 1;
    setState(next);
    setStatus('ready');
    setErrorCode(null);
  }, []);

  const reload = useCallback((): Promise<void> => {
    const mine = ++latest.current;
    return getWishlist().then(
      (next) => {
        if (mine !== latest.current) return;
        setState(next);
        setStatus('ready');
        setErrorCode(null);
      },
      (error: unknown) => {
        if (mine !== latest.current) return;
        // Keep the old state: showing a slightly old list beats showing nothing.
        setStatus('error');
        setErrorCode(error instanceof ApiError ? error.code : 'unexpected_response');
      },
    );
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const onVisibilityChange = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  // A refusal rejects and changes nothing: the state on screen is still the server's.
  const add = useCallback(async (text: string) => apply(await addWish(text)), [apply]);
  const remove = useCallback(async (wishId: string) => apply(await removeWish(wishId)), [apply]);
  const dismissNotice = useCallback(async () => apply(await dismissWishlistNotice()), [apply]);

  // A failed reload sets `status` to 'error', which makes this false and ends the reloads: no
  // loop against a signed-out session or a dead network. Any later good load makes it true again.
  const active = status === 'ready' && visible && isCheckPending(state, ad, today);

  // Depends on `active`, a boolean, and not on the state: every reload brings a new state, and
  // depending on it would start the chain (and its 2 minutes) over each time.
  useEffect(() => {
    if (!active) return;

    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const schedule = () => {
      const delay = Date.now() - startedAt < FAST_PHASE_MS ? FAST_MS : SLOW_MS;
      timer = setTimeout(() => {
        // Wait for the answer before planning the next reload, so two are never in flight.
        void reload().then(() => {
          if (!stopped) schedule();
        });
      }, delay);
    };
    schedule();

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [active, reload]);

  return { state, status, errorCode, reload, add, remove, dismissNotice };
}
