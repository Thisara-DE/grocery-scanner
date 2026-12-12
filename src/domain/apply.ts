// Turns a validated command into spreadsheet-shaped rows. Everything here is pure: no file
// access, no clock, no randomness, and the state passed in is never changed. The same operations
// replayed in order therefore always rebuild the same state.
//
// The handlers live in small files by command (apply-add.ts, apply-stock.ts); this file picks
// the right one, records the operation, and replays a whole journal.

import { applyAdd } from './apply-add';
import { RuleError, type RuleCode } from './apply-helpers';
import { applyClearCategory, applySetCategory } from './apply-category';
import { applyAttachScan, applyNoteScan, applyRecount, applyUndo, applyUse } from './apply-stock';
import { CommandSchema, type Command } from './commands';
import { emptyState, type OperationRecord, type PantryState, type ProductRecord } from './records';

export { RuleError, type RuleCode };

/**
 * Applies one command and returns the new state. Throws a RuleError, with the state untouched,
 * when the pantry cannot do it. `occurredAt` is given by the caller (the server's clock) so
 * that this function never reads one.
 */
export function applyCommand(
  state: PantryState,
  command: Command,
  occurredAt: string,
): PantryState {
  const next = applyToRows(state, command, occurredAt);
  const operation: OperationRecord = {
    operation_id: command.operationId,
    action: command.action,
    occurred_at: occurredAt,
    payload_json: JSON.stringify(command),
  };
  return { ...next, operations: [...next.operations, operation] };
}

function applyToRows(state: PantryState, command: Command, occurredAt: string): PantryState {
  switch (command.action) {
    case 'add':
      return applyAdd(state, command, occurredAt);
    case 'use':
      return applyUse(state, command, occurredAt);
    case 'recount':
      return applyRecount(state, command, occurredAt);
    case 'undo':
      return applyUndo(state, command, occurredAt);
    case 'attach_scan':
      return applyAttachScan(state, command, occurredAt);
    case 'note_scan':
      return applyNoteScan(state, command, occurredAt);
    case 'update_product':
      return applyUpdateProduct(state, command, occurredAt);
    case 'set_category':
      return applySetCategory(state, command);
    case 'clear_category':
      return applyClearCategory(state, command);
    default:
      return assertNever(command);
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled command: ${JSON.stringify(value)}`);
}

function applyUpdateProduct(
  state: PantryState,
  command: Extract<Command, { action: 'update_product' }>,
  occurredAt: string,
): PantryState {
  if (!state.products.some((product) => product.product_id === command.productId)) {
    throw new RuleError('unknown_product', `There is no product ${command.productId}`);
  }

  const { changes } = command;
  // Only the fields the person gave are overwritten. The barcode is not among them.
  const edits: Partial<ProductRecord> = {};
  if (changes.name !== undefined) edits.name = changes.name;
  if (changes.brand !== undefined) edits.brand = changes.brand;
  if (changes.variant !== undefined) edits.variant = changes.variant;
  if (changes.category !== undefined) {
    edits.category = changes.category;
    // Editing the type by hand is a person's choice, even when Claude had filled it in.
    edits.category_source = changes.category === '' ? '' : 'household_action';
  }
  if (changes.foodForm !== undefined) edits.food_form = changes.foodForm;
  if (changes.netQuantity !== undefined) edits.net_quantity = changes.netQuantity;
  if (changes.netUnit !== undefined) edits.net_unit = changes.netUnit;
  if (changes.drainedQuantity !== undefined) edits.drained_quantity = changes.drainedQuantity;
  if (changes.drainedUnit !== undefined) edits.drained_unit = changes.drainedUnit;
  if (changes.unitsPerPack !== undefined) edits.units_per_pack = changes.unitsPerPack;
  if (changes.sourceType !== undefined) edits.source_type = changes.sourceType;
  if (changes.sourceRef !== undefined) edits.source_ref = changes.sourceRef;

  return {
    ...state,
    products: state.products.map((product) =>
      product.product_id === command.productId
        ? { ...product, ...edits, verified_at: occurredAt }
        : product,
    ),
  };
}

/**
 * Rebuilds the state from the journal. Each row is parsed again with the command schema and
 * applied at its own recorded time. A row that cannot be parsed or applied means the journal is
 * corrupt, so this throws instead of skipping it.
 */
export function replay(operations: OperationRecord[]): PantryState {
  return operations.reduce((state, operation) => {
    const command = CommandSchema.parse(JSON.parse(operation.payload_json));
    return applyCommand(state, command, operation.occurred_at);
  }, emptyState());
}
