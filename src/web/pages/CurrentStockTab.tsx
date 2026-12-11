// The Current stock tab: what is in the pantry, as a table with one row per product per place.
// The table is built here in the browser from the snapshot, using the same domain code as the
// server. Search, place, type and sort order only change which rows show and in what order.

import { useEffect, useMemo } from 'react';
import type { PantryState } from '../../domain/records';
import {
  buildStockTable,
  filterStockTable,
  placesIn,
  sortStockTable,
  typesIn,
} from '../../domain/stock-table';
import { buildPantryView, searchPantry, type PantryRow } from '../../domain/view';
import type { PantrySnapshot } from '../../server/service';
import { StockFilters } from '../components/StockFilters';
import { StockTable } from '../components/StockTable';
import { usePantry } from '../usePantry';
import { useSortingPoll } from '../useSortingPoll';
import { knownFilter, useStockTableState } from '../useStockTableState';
import { usePantryOutlet } from './PantryLayout';

/** buildPantryView wants a whole PantryState; the snapshot leaves out two lists it never reads. */
function rowsFrom(snapshot: PantrySnapshot): PantryRow[] {
  const state: PantryState = { ...snapshot, attributes: [], operations: [] };
  return buildPantryView(state, snapshot.today);
}

export function CurrentStockTab() {
  const { snapshot } = usePantry();
  useSortingPoll();
  const { query } = usePantryOutlet();
  const { filter: keptFilter, order, setPlace, setType, sortBy } = useStockTableState();

  const rows = useMemo(() => (snapshot === null ? [] : rowsFrom(snapshot)), [snapshot]);
  // The whole table, before any search: the filter buttons list every place and type in the
  // pantry, not only the ones the search left.
  const table = useMemo(() => buildStockTable(rows), [rows]);
  const places = useMemo(() => placesIn(table), [table]);
  const types = useMemo(() => typesIn(table), [table]);

  const filter = knownFilter(keptFilter, places, types);
  // Forget a kept choice that is gone, so it does not switch itself on again if the place or
  // type comes back later.
  useEffect(() => {
    if (filter.place !== keptFilter.place) setPlace(filter.place);
    if (filter.type !== keptFilter.type) setType(filter.type);
  }, [filter, keptFilter, setPlace, setType]);

  const visible = useMemo(() => {
    // The search works on entries; a row stays when any of its entries matches, and keeps
    // its whole total.
    const found = new Set(searchPantry(rows, query).map((row) => row.stock_id));
    const searched = table.filter((row) => row.entries.some((entry) => found.has(entry.stock_id)));
    return sortStockTable(filterStockTable(searched, filter), order);
  }, [rows, table, query, filter, order]);

  if (table.length === 0) return <p>Nothing in the pantry yet.</p>;

  return (
    <>
      {snapshot?.sorting.state === 'paused' && (
        <p className="notice" role="status">
          Sorting into types is not working at the moment. Everything else works as usual.
        </p>
      )}
      <StockFilters
        places={places}
        types={types}
        filter={filter}
        onPlace={setPlace}
        onType={setType}
      />
      {visible.length > 0 ? (
        <StockTable
          rows={visible}
          order={order}
          sorting={snapshot?.sorting ?? { state: 'off', gaveUp: [] }}
          onSort={sortBy}
        />
      ) : query.trim() !== '' ? (
        <p>Nothing matches “{query.trim()}”.</p>
      ) : (
        <p>Nothing matches the chosen place and type.</p>
      )}
    </>
  );
}
