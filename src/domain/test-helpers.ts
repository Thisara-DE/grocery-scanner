// Shared by the domain tests only; no production code imports this file.
// IDs are fixed so a test run always produces the same rows.

import { CommandSchema, type Command } from './commands';
import { emptyState, type PantryState } from './records';
import { applyCommand } from './apply';

/** A valid, deterministic v4-shaped UUID: uuid(1) and uuid(2) differ only in the last digits. */
export function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

// The IDs a command with operation number n creates (they derive from its operation id).
export const prd = (n: number) => `prd_${uuid(n)}`;
export const stk = (n: number) => `stk_${uuid(n)}`;
export const mov = (n: number) => `mov_${uuid(n)}`;

export const CHICKPEAS_BARCODE = '036000291452';
export const NOW = '2026-12-08T09:00:00.000Z';

// Commands are built as plain objects and then run through the real schema, so a test can never
// use a command shape the app would reject.
function parse(input: Record<string, unknown>): Command {
  return CommandSchema.parse(input);
}

/** An add of 2 chickpeas with no dates; pass overrides for anything else. */
export function addCommand(n: number, overrides: Record<string, unknown> = {}): Command {
  return parse({
    action: 'add',
    operationId: uuid(n),
    mode: 'purchase',
    product: { newProduct: { name: 'Chickpeas', barcode: CHICKPEAS_BARCODE } },
    quantity: 2,
    location: 'Kitchen Pantry',
    dates: [],
    scans: [],
    ...overrides,
  });
}

export function bestBefore(normalizedDate: string, precision: 'day' | 'month' | 'year') {
  return { dateKind: 'best_before', precision, normalizedDate, sourceType: 'manual_label' };
}

export function consumeCommand(
  n: number,
  stockId: string,
  quantity: number,
  reason = 'used',
  overrides: Record<string, unknown> = {},
): Command {
  return parse({ action: 'use', operationId: uuid(n), stockId, quantity, reason, ...overrides });
}

export function recountCommand(n: number, stockId: string, countedQuantity: number): Command {
  return parse({ action: 'recount', operationId: uuid(n), stockId, countedQuantity });
}

export function undoCommand(n: number, targetN: number): Command {
  return parse({ action: 'undo', operationId: uuid(n), targetOperationId: uuid(targetN) });
}

export function attachScanCommand(n: number, stockId: string, raw: string): Command {
  return parse({ action: 'attach_scan', operationId: uuid(n), stockId, raw });
}

export function noteScanCommand(n: number, raw: string, profile = 'camera_builtin'): Command {
  return parse({ action: 'note_scan', operationId: uuid(n), raw, profile });
}

export function updateProductCommand(
  n: number,
  productId: string,
  changes: Record<string, unknown>,
): Command {
  return parse({ action: 'update_product', operationId: uuid(n), productId, changes });
}

export function setCategoryCommand(
  n: number,
  productId: string,
  category: string,
  source: 'derived_estimate' | 'household_action',
): Command {
  return parse({ action: 'set_category', operationId: uuid(n), productId, category, source });
}

export function clearCategoryCommand(
  n: number,
  target: { productId: string } | { allSortedByClaude: true },
): Command {
  return parse({ action: 'clear_category', operationId: uuid(n), target });
}

/** Applies the commands in order, each at `NOW`, starting from an empty pantry. */
export function run(...commands: Command[]): PantryState {
  return commands.reduce((state, command) => applyCommand(state, command, NOW), emptyState());
}

/** Freezes a value all the way down, so any attempt to change it throws in strict mode. */
export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
