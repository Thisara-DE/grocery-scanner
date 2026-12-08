// Holds the pantry snapshot for every page. It loads once when the app opens; a page calls
// `apply(snapshot)` with the snapshot an operation returns, so nothing needs a second request.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { PantrySnapshot } from '../server/service';
import { ApiError, getPantry } from './api';

export interface PantryContextValue {
  /** The latest pantry we have. After a failed refresh this is still the last good one. */
  snapshot: PantrySnapshot | null;
  /** 'error' means the latest load failed; `snapshot` may still hold older data. */
  status: 'loading' | 'ready' | 'error';
  /** When `snapshot` was received, for the "Updated 14:05" line. Null until the first load. */
  loadedAt: Date | null;
  /** The code of the latest load failure (see messages.ts), or null when the last load worked. */
  errorCode: string | null;
  /** Loads the pantry again. Never rejects: a failure sets `status` and `errorCode`. */
  refresh: () => Promise<void>;
  /** Replaces the snapshot, for example with the one a successful operation returned. */
  apply: (snapshot: PantrySnapshot) => void;
}

const PantryContext = createContext<PantryContextValue | null>(null);

export function PantryProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<PantrySnapshot | null>(null);
  const [status, setStatus] = useState<PantryContextValue['status']>('loading');
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  // Counts every load and every apply(). A load that finishes after a newer one has started
  // (or after apply() ran) is out of date, and its answer is dropped instead of overwriting.
  const latest = useRef(0);

  const apply = useCallback((next: PantrySnapshot) => {
    latest.current += 1;
    setSnapshot(next);
    setLoadedAt(new Date());
    setStatus('ready');
    setErrorCode(null);
  }, []);

  // Written with .then rather than await so the state updates are plainly inside callbacks,
  // which is what the lint rule about setting state in an effect needs to see.
  const refresh = useCallback((): Promise<void> => {
    const mine = ++latest.current;
    return getPantry().then(
      (next) => {
        if (mine !== latest.current) return;
        setSnapshot(next);
        setLoadedAt(new Date());
        setStatus('ready');
        setErrorCode(null);
      },
      (error: unknown) => {
        if (mine !== latest.current) return;
        // Keep the old snapshot: showing slightly old data beats showing nothing.
        setStatus('error');
        setErrorCode(error instanceof ApiError ? error.code : 'unexpected_response');
      },
    );
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const value = useMemo(
    () => ({ snapshot, status, loadedAt, errorCode, refresh, apply }),
    [snapshot, status, loadedAt, errorCode, refresh, apply],
  );

  return <PantryContext value={value}>{children}</PantryContext>;
}

export function usePantry(): PantryContextValue {
  const value = useContext(PantryContext);
  if (value === null) throw new Error('usePantry must be used inside a PantryProvider');
  return value;
}
