// Small building blocks shared by the command handlers (apply-add.ts, apply-stock.ts, apply.ts).
// Everything here is pure: no clock, no randomness, no input is ever changed.

import { readBarcode, type BarcodeReading } from './barcode';
import type { ScanProfile } from './commands';
import type { ScanRecord, StockRecord } from './records';

export type RuleCode =
  | 'unknown_product'
  | 'unknown_stock'
  | 'insufficient_stock'
  | 'unknown_operation'
  | 'not_undoable'
  | 'already_undone'
  | 'undo_would_go_negative'
  | 'category_set_by_person'
  | 'unknown_place';

/** A command that is well formed but that the pantry cannot do right now (see `code`). */
export class RuleError extends Error {
  readonly code: RuleCode;

  constructor(code: RuleCode, message: string) {
    super(message);
    this.name = 'RuleError';
    this.code = code;
  }
}

/**
 * Reads a scan or barcode. A GS1 date has a two-digit year, so reading it needs a reference
 * year to pick the century. The default is the machine clock, which would make a replay give
 * a different answer in another year, so the year of the operation is used instead.
 */
export function readScan(raw: string, occurredAt: string): BarcodeReading {
  const year = /^\d{4}/.test(occurredAt) ? Number(occurredAt.slice(0, 4)) : undefined;
  return readBarcode(raw, year === undefined ? undefined : { referenceYear: year });
}

/**
 * One Scans row per scan, numbered from 1 in input order, with the text kept exactly as received.
 * `profile` says how the scans were read; '' (the default) means it was not recorded.
 */
export function buildScanRows(
  scans: readonly string[],
  operationId: string,
  stockId: string,
  occurredAt: string,
  profile: ScanProfile | '' = '',
): ScanRecord[] {
  return scans.map((raw, index) => {
    const reading = readScan(raw, occurredAt);
    return {
      scan_id: `scn_${operationId}_${index + 1}`,
      operation_id: operationId,
      stock_id: stockId,
      captured_at: occurredAt,
      raw_received_text: raw,
      detected_syntax: reading.syntax,
      parsed_ai_json: JSON.stringify({
        elements: reading.elements,
        lot: reading.lot,
        serial: reading.serial,
        dates: reading.dates,
      }),
      parse_status: reading.parse_status,
      device_profile: profile,
    };
  });
}

/**
 * Changes the count of one stock row by `delta` and returns the new list of rows. The caller has
 * already checked that the count stays at zero or above. `package_count` is always the sum of
 * the stock's movements, and the state follows from it: depleted at zero.
 */
export function changeStockCount(
  stock: readonly StockRecord[],
  stockId: string,
  delta: number,
  lastCountedAt?: string,
): StockRecord[] {
  return stock.map((row): StockRecord => {
    if (row.stock_id !== stockId) return row;
    const count = (row.package_count ?? 0) + delta;
    return {
      ...row,
      package_count: count,
      stock_state: count > 0 ? 'in_stock' : 'depleted',
      last_counted_at: lastCountedAt ?? row.last_counted_at,
    };
  });
}
