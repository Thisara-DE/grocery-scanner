// The place filter, type filter and sort order of the stock table. They are kept in
// sessionStorage, so they survive going to a stock page and back, and are forgotten when the
// browser tab is closed (a filter from last week would only confuse).

import { useCallback, useEffect, useState } from 'react';
import { categoryKey } from '../domain/categories';
import type { SortColumn, StockTableFilter, StockTableOrder } from '../domain/stock-table';

const STORAGE_KEY = 'pantry.stockTable.v1';

interface TableState {
  filter: StockTableFilter;
  order: StockTableOrder;
}

const DEFAULT_STATE: TableState = {
  filter: { place: null, type: null },
  order: { column: 'product', direction: 'asc' },
};

const COLUMNS: readonly SortColumn[] = ['product', 'brand', 'place', 'type', 'quantity', 'date'];

/** A string or null: the shape of a filter choice. */
function isChoice(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

/** What sessionStorage holds, or the defaults when it holds nothing usable. Never throws. */
function readState(): TableState {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null');
    if (typeof stored !== 'object' || stored === null) return DEFAULT_STATE;
    const { place, type, column, direction } = stored as Record<string, unknown>;
    if (
      !isChoice(place) ||
      !isChoice(type) ||
      !COLUMNS.includes(column as SortColumn) ||
      (direction !== 'asc' && direction !== 'desc')
    ) {
      return DEFAULT_STATE;
    }
    return { filter: { place, type }, order: { column: column as SortColumn, direction } };
  } catch {
    // Not JSON, or sessionStorage is blocked: start fresh.
    return DEFAULT_STATE;
  }
}

function writeState(state: TableState): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ ...state.filter, ...state.order }));
  } catch {
    // Storage full or blocked: the table still works, it just forgets next time.
  }
}

export function useStockTableState(): {
  filter: StockTableFilter;
  order: StockTableOrder;
  setPlace(place: string | null): void;
  setType(type: string | null): void;
  sortBy(column: SortColumn): void;
} {
  const [state, setState] = useState<TableState>(readState);

  useEffect(() => writeState(state), [state]);

  const setPlace = useCallback((place: string | null) => {
    setState((current) => ({ ...current, filter: { ...current.filter, place } }));
  }, []);
  const setType = useCallback((type: string | null) => {
    setState((current) => ({ ...current, filter: { ...current.filter, type } }));
  }, []);
  const sortBy = useCallback((column: SortColumn) => {
    setState((current) => ({
      ...current,
      order: {
        column,
        // The same column again reverses it; a new column starts A to Z (or earliest first).
        direction:
          current.order.column === column && current.order.direction === 'asc' ? 'desc' : 'asc',
      },
    }));
  }, []);

  return { filter: state.filter, order: state.order, setPlace, setType, sortBy };
}

/**
 * The kept filter, with a place or type that is no longer in the pantry turned back into "all".
 * Returns the same object when nothing had to change, so a caller can tell by `===`.
 */
export function knownFilter(
  filter: StockTableFilter,
  places: readonly string[],
  types: readonly string[],
): StockTableFilter {
  const has = (list: readonly string[], value: string) =>
    list.some((item) => categoryKey(item) === categoryKey(value));
  const place = filter.place !== null && !has(places, filter.place) ? null : filter.place;
  const type = filter.type !== null && !has(types, filter.type) ? null : filter.type;
  return place === filter.place && type === filter.type ? filter : { place, type };
}
