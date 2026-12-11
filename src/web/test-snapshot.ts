// Shared by the web tests only; no production code imports this file.
// Builds a PantrySnapshot the way the server does, but from real domain commands instead of
// hand-written rows, so a test can never use a pantry the app could not have produced.

import type { Command } from '../domain/commands';
import { buildStockTable, type StockTableRow } from '../domain/stock-table';
import { run } from '../domain/test-helpers';
import { buildPantryView } from '../domain/view';
import type { PantrySnapshot, SortingStatus } from '../server/service';

/** The snapshot of a pantry built by applying `commands` in order to an empty one. */
export function snapshotFrom(
  commands: Command[],
  today = '2026-12-08',
  sorting: SortingStatus = { state: 'off', gaveUp: [] },
): PantrySnapshot {
  const state = run(...commands);
  return {
    products: state.products,
    stock: state.stock,
    dates: state.dates,
    movements: state.movements,
    scans: state.scans,
    revision: state.operations.length,
    today,
    sorting,
  };
}

/** The table rows of a pantry built from `commands`, for component tests that skip the page. */
export function stockTableFrom(commands: Command[], today = '2026-12-08'): StockTableRow[] {
  return buildStockTable(buildPantryView(run(...commands), today));
}

/** A `fetch` response carrying JSON, for tests that fake the network. */
export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
