// The commands that work on stock that is already in the pantry: use, recount, undo, attach_scan, note_scan.

import { RuleError, buildScanRows, changeStockCount } from './apply-helpers';
import type { Command } from './commands';
import type { MovementRecord, PantryState, StockRecord } from './records';

function findStock(state: PantryState, stockId: string): StockRecord {
  const stock = state.stock.find((row) => row.stock_id === stockId);
  if (!stock) throw new RuleError('unknown_stock', `There is no stock ${stockId}`);
  return stock;
}

function withMovement(
  state: PantryState,
  stock: StockRecord[],
  movement: MovementRecord,
): PantryState {
  return { ...state, stock, movements: [...state.movements, movement] };
}

const USE_ACTIONS = { used: 'use', discarded: 'discard', donated: 'donate' } as const;

export function applyUse(
  state: PantryState,
  command: Extract<Command, { action: 'use' }>,
  occurredAt: string,
): PantryState {
  const stock = findStock(state, command.stockId);
  const available = stock.package_count ?? 0;
  if (command.quantity > available) {
    throw new RuleError(
      'insufficient_stock',
      `Cannot use ${command.quantity}: only ${available} left`,
    );
  }

  const next = withMovement(
    state,
    changeStockCount(state.stock, stock.stock_id, -command.quantity),
    {
      movement_id: `mov_${command.operationId}`,
      operation_id: command.operationId,
      stock_id: stock.stock_id,
      action: USE_ACTIONS[command.reason],
      quantity_delta: -command.quantity,
      occurred_at: occurredAt,
      reason: command.reason,
      reverses_movement_id: '',
    },
  );
  if (!command.scan) return next;

  // The scan that led to this use is kept with it. Undoing the use leaves the scan row alone:
  // the barcode was still read.
  const { raw, profile } = command.scan;
  return {
    ...next,
    scans: [
      ...next.scans,
      ...buildScanRows([raw], command.operationId, stock.stock_id, occurredAt, profile),
    ],
  };
}

export function applyRecount(
  state: PantryState,
  command: Extract<Command, { action: 'recount' }>,
  occurredAt: string,
): PantryState {
  const stock = findStock(state, command.stockId);
  // The movement holds the difference, even when it is zero: the count itself is worth recording.
  const delta = command.countedQuantity - (stock.package_count ?? 0);

  return withMovement(state, changeStockCount(state.stock, stock.stock_id, delta, occurredAt), {
    movement_id: `mov_${command.operationId}`,
    operation_id: command.operationId,
    stock_id: stock.stock_id,
    action: 'recount',
    quantity_delta: delta,
    occurred_at: occurredAt,
    reason: 'recount',
    reverses_movement_id: '',
  });
}

// These are the only commands that write a movement worth reversing. Undoing an undo,
// a scan or a product edit has no meaning, so it is refused.
const UNDOABLE_ACTIONS = new Set(['add', 'use', 'recount']);

// The movements that mean somebody looked at the shelf and set `last_counted_at`.
const COUNT_ACTIONS: ReadonlySet<string> = new Set(['add_initial_count', 'recount']);

/**
 * When the stock row was last counted, ignoring `undoneMovementId` and every count already undone:
 * the time of the last such count in journal order, or '' when none is left.
 */
function latestStandingCount(
  movements: readonly MovementRecord[],
  stockId: string,
  undoneMovementId: string,
): string {
  const reversed = new Set(movements.map((movement) => movement.reverses_movement_id));
  reversed.add(undoneMovementId);
  const standing = movements.filter(
    (movement) =>
      movement.stock_id === stockId &&
      COUNT_ACTIONS.has(movement.action) &&
      !reversed.has(movement.movement_id),
  );
  return standing.at(-1)?.occurred_at ?? '';
}

export function applyUndo(
  state: PantryState,
  command: Extract<Command, { action: 'undo' }>,
  occurredAt: string,
): PantryState {
  const target = state.operations.find(
    (operation) => operation.operation_id === command.targetOperationId,
  );
  if (!target) {
    throw new RuleError('unknown_operation', `There is no operation ${command.targetOperationId}`);
  }
  if (!UNDOABLE_ACTIONS.has(target.action)) {
    throw new RuleError('not_undoable', `A ${target.action} cannot be undone`);
  }

  const targetMovementId = `mov_${target.operation_id}`;
  if (state.movements.some((movement) => movement.reverses_movement_id === targetMovementId)) {
    throw new RuleError('already_undone', 'That operation has already been undone');
  }
  const targetMovement = state.movements.find(
    (movement) => movement.movement_id === targetMovementId,
  );
  if (!targetMovement) {
    throw new RuleError('not_undoable', `Operation ${target.operation_id} has no movement`);
  }

  const stock = findStock(state, targetMovement.stock_id);
  const delta = -(targetMovement.quantity_delta ?? 0);
  if ((stock.package_count ?? 0) + delta < 0) {
    throw new RuleError(
      'undo_would_go_negative',
      'Undoing this would take the stock below zero, because some of it has been used since',
    );
  }

  // An undone count no longer stands, so the row was last counted by the latest count that does
  // ('' when none is left). Undoing anything else leaves the timestamp alone.
  const lastCountedAt = COUNT_ACTIONS.has(targetMovement.action)
    ? latestStandingCount(state.movements, stock.stock_id, targetMovementId)
    : undefined;

  return withMovement(state, changeStockCount(state.stock, stock.stock_id, delta, lastCountedAt), {
    movement_id: `mov_${command.operationId}`,
    operation_id: command.operationId,
    stock_id: stock.stock_id,
    action: 'undo',
    quantity_delta: delta,
    occurred_at: occurredAt,
    reason: 'undo',
    reverses_movement_id: targetMovementId,
  });
}

export function applyAttachScan(
  state: PantryState,
  command: Extract<Command, { action: 'attach_scan' }>,
  occurredAt: string,
): PantryState {
  const stock = findStock(state, command.stockId);
  return {
    ...state,
    scans: [
      ...state.scans,
      ...buildScanRows([command.raw], command.operationId, stock.stock_id, occurredAt),
    ],
  };
}

/**
 * Records a scan that changed nothing: one Scans row with no stock row and no movement. It is not
 * in UNDOABLE_ACTIONS, so it cannot be undone (there is nothing to put back).
 */
export function applyNoteScan(
  state: PantryState,
  command: Extract<Command, { action: 'note_scan' }>,
  occurredAt: string,
): PantryState {
  return {
    ...state,
    scans: [
      ...state.scans,
      ...buildScanRows([command.raw], command.operationId, '', occurredAt, command.profile),
    ],
  };
}
