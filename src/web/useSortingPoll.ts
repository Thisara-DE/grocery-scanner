// While Claude is sorting products into types, the Current stock tab reloads the pantry quietly
// so a `Sorting…` cell turns into its type without anyone pressing Refresh.
// Every 4 seconds for the first 2 minutes, then every 30 seconds: a person watching sees the
// first answers soon, and a page left open does not keep asking the server all evening.

import { useEffect, useState } from 'react';
import { NOT_SORTED } from '../domain/categories';
import type { PantrySnapshot } from '../server/service';
import { usePantry } from './usePantry';

const FAST_MS = 4_000;
const SLOW_MS = 30_000;
const FAST_PHASE_MS = 2 * 60_000;

/** True when the sorter works and a product with stock still waits for its type. */
function hasProductBeingSorted(snapshot: PantrySnapshot | null): boolean {
  if (snapshot === null || snapshot.sorting.state !== 'working') return false;
  const inStock = new Set(
    snapshot.stock.filter((stock) => (stock.package_count ?? 0) > 0).map((s) => s.product_id),
  );
  return snapshot.products.some(
    (product) =>
      inStock.has(product.product_id) &&
      product.category === NOT_SORTED &&
      !snapshot.sorting.gaveUp.includes(product.product_id),
  );
}

export function useSortingPoll(): void {
  const { snapshot, status, refresh } = usePantry();
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');

  useEffect(() => {
    const onVisibilityChange = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  // A failed reload sets `status` to 'error', which makes this false and ends the reloads: no
  // loop against a signed-out session or a dead network. Pressing Retry (or any later good
  // load) makes it true again.
  const active = status === 'ready' && visible && hasProductBeingSorted(snapshot);

  // The effect depends on `active`, a boolean, and not on the snapshot. Every reload brings a
  // new snapshot, and depending on it would start the chain (and the 2 minutes) over each time,
  // so the page would reload every 4 seconds for as long as it is open. `refresh` does not set
  // `status` to 'loading' while it runs, so `active` also stays true during a reload.
  useEffect(() => {
    if (!active) return;

    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const schedule = () => {
      const delay = Date.now() - startedAt < FAST_PHASE_MS ? FAST_MS : SLOW_MS;
      timer = setTimeout(() => {
        // Wait for the answer before planning the next reload, so two are never in flight.
        void refresh().then(() => {
          if (!stopped) schedule();
        });
      }, delay);
    };
    schedule();

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [active, refresh]);
}
