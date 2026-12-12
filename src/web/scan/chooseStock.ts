// Which stock row does a scanned code take a package from? Pure: it reads the pantry snapshot the
// browser already holds, so the Use up screen can answer at once and then post one `use` command.

import { readBarcode } from '../../domain/barcode';
import type { PantryState } from '../../domain/records';
import { buildPantryView, type PantryRow } from '../../domain/view';
import type { PantrySnapshot } from '../../server/service';

export type ScanTarget =
  /** Not a global product code (bad check digit, store-only code, a URL ...). */
  | { kind: 'not_product' }
  /** Take one package from this row. */
  | { kind: 'take'; row: PantryRow }
  /** A product code with nothing to take; the name is null when the pantry has never seen it. */
  | { kind: 'none'; productName: string | null };

/** Picks the row to take from: the earliest date wins, wherever the row is kept. */
export function chooseStock(snapshot: PantrySnapshot, raw: string): ScanTarget {
  const { gtin14 } = readBarcode(raw);
  if (gtin14 === null) return { kind: 'not_product' };

  // A product saved without a barcode has gtin14 '', which a real code never equals.
  const matching = snapshot.products.filter((product) => product.gtin14 === gtin14);
  const productIds = new Set(matching.map((product) => product.product_id));

  // buildPantryView wants a whole PantryState; the snapshot leaves out two lists it never reads.
  const state: PantryState = { ...snapshot, attributes: [], operations: [] };
  // It lists only rows with something left, so a row with a count of 0 can never be chosen.
  const rows = buildPantryView(state, snapshot.today).filter((row) =>
    productIds.has(row.product_id),
  );

  let best: PantryRow | null = null;
  for (const row of rows) {
    if (best === null || isEarlier(row, best)) best = row;
  }
  if (best !== null) return { kind: 'take', row: best };

  return { kind: 'none', productName: matching[0]?.name ?? null };
}

/** True when `row` has a strictly earlier date than `other`; a row with no date is the latest. */
function isEarlier(row: PantryRow, other: PantryRow): boolean {
  if (row.earliest_end === null) return false;
  if (other.earliest_end === null) return true;
  return row.earliest_end < other.earliest_end;
}
