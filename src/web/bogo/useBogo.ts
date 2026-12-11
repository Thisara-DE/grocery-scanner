// Holds the saved weekly ad for the Publix BOGO tab, and keeps it fresh while it matters.
//
// While the ad's stock is being checked (`checking`: uploads on, never matched, not given up, not
// already over) it reloads quietly every 4 seconds for the first 2 minutes, then every 30 seconds, so a row's
// `Checking stock…` turns into its answer without anyone pressing Refresh. It follows
// useSortingPoll.ts: the same timing, the same reasons, the same ways to stop.

import { useCallback, useEffect, useRef, useState } from 'react';
import { isStockBeingChecked } from '../../domain/bogo';
import type { BogoState } from '../../server/bogo-routes';
import { ApiError, changeBogoItem, getBogo, removeBogoItem } from '../api';

const FAST_MS = 4_000;
const SLOW_MS = 30_000;
const FAST_PHASE_MS = 2 * 60_000;

export interface BogoContextValue {
  /** The latest state we have. After a failed reload this is still the last good one. */
  state: BogoState | null;
  /** 'error' means the latest load failed; `state` may still hold older data. */
  status: 'loading' | 'ready' | 'error';
  /** The code of the latest load failure (see messages.ts), or null when the last load worked. */
  errorCode: string | null;
  /** Loads the ad again. Never rejects: a failure sets `status` and `errorCode`. */
  reload: () => Promise<void>;
  /** Replaces the state, for example with the one a finished upload returned. */
  apply: (state: BogoState) => void;
  /** Marks an item To buy or bought. Rejects with the ApiError when the server refuses. */
  change: (itemId: string, change: { toBuy?: boolean; bought?: boolean }) => Promise<void>;
  /** Takes an item off the ad. Rejects with the ApiError when the server refuses. */
  remove: (itemId: string) => Promise<void>;
}

/** The same rule as buildBogoView's `checking`, asked of the domain so the two cannot differ. */
function isBeingChecked(state: BogoState | null, today: string | null): boolean {
  return (
    state !== null &&
    state.ad !== null &&
    today !== null &&
    isStockBeingChecked(state.ad, state.uploads, today)
  );
}

/**
 * `today` is the pantry's day (snapshot.today), the one buildBogoView uses; null until the pantry
 * has loaded, and nothing is reloaded until it is known.
 */
export function useBogo(today: string | null): BogoContextValue {
  const [state, setState] = useState<BogoState | null>(null);
  const [status, setStatus] = useState<BogoContextValue['status']>('loading');
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');

  // Counts every load and every apply(). A load that finishes after a newer one has started (or
  // after an apply) is out of date, and its answer is dropped instead of overwriting.
  const latest = useRef(0);

  const apply = useCallback((next: BogoState) => {
    latest.current += 1;
    setState(next);
    setStatus('ready');
    setErrorCode(null);
  }, []);

  const reload = useCallback((): Promise<void> => {
    const mine = ++latest.current;
    return getBogo().then(
      (next) => {
        if (mine !== latest.current) return;
        setState(next);
        setStatus('ready');
        setErrorCode(null);
      },
      (error: unknown) => {
        if (mine !== latest.current) return;
        // Keep the old state: showing a slightly old ad beats showing nothing.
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

  /** Sends a change and holds the answer. The ad being replaced means ours is old: load the new one. */
  const send = useCallback(
    async (request: (adId: string) => Promise<BogoState>): Promise<void> => {
      const adId = state?.ad?.id;
      if (adId === undefined) return;
      try {
        apply(await request(adId));
      } catch (error) {
        if (error instanceof ApiError && error.code === 'ad_replaced') await reload();
        throw error;
      }
    },
    [state, apply, reload],
  );

  const change = useCallback(
    (itemId: string, changes: { toBuy?: boolean; bought?: boolean }) =>
      send((adId) => changeBogoItem(itemId, { adId, ...changes })),
    [send],
  );

  const remove = useCallback(
    (itemId: string) => send((adId) => removeBogoItem(itemId, adId)),
    [send],
  );

  // A failed reload sets `status` to 'error', which makes this false and ends the reloads: no
  // loop against a signed-out session or a dead network. Any later good load makes it true again.
  const active = status === 'ready' && visible && isBeingChecked(state, today);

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

  return { state, status, errorCode, reload, apply, change, remove };
}
