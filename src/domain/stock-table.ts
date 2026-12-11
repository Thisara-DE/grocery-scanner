// The read model for the "Current stock" table: one row per product per place, with filters and sorting.
// Pure, like view.ts: no clock, no I/O, and inputs are never changed.

import { NOT_SORTED, categoryKey } from './categories';
import { PLACES, placeFor } from './places';
import type { PantryRow } from './view';

export interface StockTableRow {
  key: string; // product_id + '|' + categoryKey(place)
  product_id: string;
  name: string;
  brand: string;
  size_label: string;
  place: string; // the house spelling for a house place, else the first spelling met
  category: string; // '' = not sorted
  quantity: number; // sum over entries
  /** The entry to describe the date with: the earliest deadline; else one with a date; else the first. */
  dateRow: PantryRow;
  entries: PantryRow[];
}

export type SortColumn = 'product' | 'brand' | 'place' | 'type' | 'quantity' | 'date';
export interface StockTableOrder {
  column: SortColumn;
  direction: 'asc' | 'desc';
}
export interface StockTableFilter {
  place: string | null; // null = all places
  type: string | null; // null = all types; '' = not sorted
}

/** Text compare used for every column, the same way buildPantryView compares names. */
function compareText(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'accent' });
}

/** The entry that stands for the row's date: earliest deadline, else any entry with a date, else the first. */
function pickDateRow(first: PantryRow, entries: readonly PantryRow[]): PantryRow {
  let earliest: PantryRow | null = null;
  for (const entry of entries) {
    if (entry.earliest_end === null) continue;
    // Strictly earlier only, so on a tie the entry that came first stays.
    if (
      earliest === null ||
      earliest.earliest_end === null ||
      entry.earliest_end < earliest.earliest_end
    ) {
      earliest = entry;
    }
  }
  // A sell_by-only entry has a known date even though it is no eating deadline.
  return earliest ?? entries.find((entry) => !entry.date_unknown) ?? first;
}

/** One row per product per place, in the order each first appears in `rows`. */
export function buildStockTable(rows: readonly PantryRow[]): StockTableRow[] {
  const groups = new Map<string, PantryRow[]>();
  for (const row of rows) {
    // Places that differ only by capitals or spaces are the same place.
    const key = `${row.product_id}|${categoryKey(row.location)}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  const table: StockTableRow[] = [];
  for (const [key, entries] of groups) {
    const first = entries[0];
    if (!first) continue; // a group always has an entry; this only satisfies the type checker
    table.push({
      key,
      product_id: first.product_id,
      name: first.name,
      brand: first.brand,
      size_label: first.size_label,
      place: placeFor(first.location) ?? first.location,
      category: first.category,
      quantity: entries.reduce((sum, entry) => sum + entry.quantity, 0),
      dateRow: pickDateRow(first, entries),
      entries,
    });
  }
  return table;
}

/** One spelling per key (the first met), A to Z. */
function distinctSpellings(values: readonly string[]): string[] {
  const byKey = new Map<string, string>();
  for (const value of values) {
    const key = categoryKey(value);
    if (!byKey.has(key)) byKey.set(key, value);
  }
  return [...byKey.values()].sort(compareText);
}

/**
 * The places for the filter buttons: the house places always, in house order, then any other
 * place an older entry still holds, A to Z.
 */
export function placesIn(table: readonly StockTableRow[]): string[] {
  const others = table.map((row) => row.place).filter((place) => placeFor(place) === null);
  return [...PLACES, ...distinctSpellings(others)];
}

/** The types in the table for the filter buttons, A to Z, with "not sorted" ('') last when present. */
export function typesIn(table: readonly StockTableRow[]): string[] {
  const all = distinctSpellings(table.map((row) => row.category));
  const sorted = all.filter((type) => type !== NOT_SORTED);
  return sorted.length === all.length ? sorted : [...sorted, NOT_SORTED];
}

/** Rows in the chosen place and of the chosen type; null means all. Matches ignore capitals and spaces. */
export function filterStockTable(
  table: readonly StockTableRow[],
  filter: StockTableFilter,
): StockTableRow[] {
  const place = filter.place === null ? null : categoryKey(filter.place);
  const type = filter.type === null ? null : categoryKey(filter.type);
  return table.filter(
    (row) =>
      (place === null || categoryKey(row.place) === place) &&
      (type === null || categoryKey(row.category) === type),
  );
}

/** Compares two optional values so an empty one goes last whichever way the column is sorted. */
function compareEmptyLast<T>(
  a: T | null,
  b: T | null,
  direction: number,
  compare: (x: T, y: T) => number,
): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return direction * compare(a, b);
}

function compareColumn(order: StockTableOrder, a: StockTableRow, b: StockTableRow): number {
  const direction = order.direction === 'asc' ? 1 : -1;
  switch (order.column) {
    case 'product':
      return direction * compareText(a.name, b.name);
    case 'brand':
      return direction * compareText(a.brand, b.brand);
    case 'place':
      return direction * compareText(a.place, b.place);
    case 'quantity':
      return direction * (a.quantity - b.quantity);
    case 'type':
      return compareEmptyLast(
        a.category === NOT_SORTED ? null : categoryKey(a.category),
        b.category === NOT_SORTED ? null : categoryKey(b.category),
        direction,
        compareText,
      );
    case 'date':
      // Dates are 'YYYY-MM-DD', so plain string order is date order.
      return compareEmptyLast(a.dateRow.earliest_end, b.dateRow.earliest_end, direction, (x, y) =>
        x < y ? -1 : x > y ? 1 : 0,
      );
  }
}

/** A sorted copy. Ties fall back to product name, then place, always A to Z, so the order is steady. */
export function sortStockTable(
  table: readonly StockTableRow[],
  order: StockTableOrder,
): StockTableRow[] {
  return [...table].sort((a, b) => {
    const byColumn = compareColumn(order, a, b);
    if (byColumn !== 0) return byColumn;
    const byName = compareText(a.name, b.name);
    if (byName !== 0) return byName;
    const byPlace = compareText(a.place, b.place);
    if (byPlace !== 0) return byPlace;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0; // same name and place: different products
  });
}
