// The `add` command: put new packages into the pantry.

import { RuleError, buildScanRows, changeStockCount, readScan } from './apply-helpers';
import type { Command } from './commands';
import type { DateRecord, PantryState, ProductRecord, StockRecord } from './records';

type AddCommand = Extract<Command, { action: 'add' }>;
type DateInput = AddCommand['dates'][number];

/** Returns the pantry after the add. Every rule is checked before anything is built. */
export function applyAdd(state: PantryState, command: AddCommand, occurredAt: string): PantryState {
  const operationId = command.operationId;
  const { product, isNew } = resolveProduct(state, command, occurredAt);

  const joined = findJoinableStock(state, command, product.product_id);
  const stockId = joined?.stock_id ?? `stk_${operationId}`;

  const isCount = command.mode === 'initial_count';
  // A count means the person looked at the shelf, so it also marks the row as counted.
  const lastCountedAt = isCount ? occurredAt : undefined;

  const stock = joined
    ? changeStockCount(state.stock, stockId, command.quantity, lastCountedAt)
    : [...state.stock, newStockRow(command, product.product_id, stockId, occurredAt)];

  // A joined row already has these dates (that is what "equal" means), so they are not added twice.
  const dates = joined ? [] : buildDateRows(command.dates, operationId, stockId, occurredAt);

  return {
    ...state,
    products: isNew ? [...state.products, product] : state.products,
    stock,
    dates: [...state.dates, ...dates],
    movements: [
      ...state.movements,
      {
        movement_id: `mov_${operationId}`,
        operation_id: operationId,
        stock_id: stockId,
        action: isCount ? 'add_initial_count' : 'add_purchase',
        quantity_delta: command.quantity,
        occurred_at: occurredAt,
        reason: '',
        reverses_movement_id: '',
      },
    ],
    scans: [
      ...state.scans,
      ...buildScanRows(command.scans, operationId, stockId, occurredAt, command.scanProfile),
    ],
  };
}

// --- Product ---------------------------------------------------------------------------------

function resolveProduct(
  state: PantryState,
  command: AddCommand,
  occurredAt: string,
): { product: ProductRecord; isNew: boolean } {
  if ('productId' in command.product) {
    const productId = command.product.productId;
    const existing = state.products.find((product) => product.product_id === productId);
    if (!existing) throw new RuleError('unknown_product', `There is no product ${productId}`);
    return { product: existing, isNew: false };
  }

  const details = command.product.newProduct;
  const reading = details.barcode === undefined ? null : readScan(details.barcode, occurredAt);
  const gtin14 = reading?.gtin14 ?? '';

  // Only a global GTIN identifies a product everywhere. Store-specific and unknown codes have no
  // gtin14, so they never match here: the same digits can mean different products.
  if (gtin14 !== '') {
    const existing = state.products.find((product) => product.gtin14 === gtin14);
    if (existing) return { product: existing, isNew: false };
  }

  return {
    isNew: true,
    product: {
      product_id: `prd_${command.operationId}`,
      gtin14,
      original_barcode: details.barcode ?? '',
      barcode_scope: reading?.scope ?? '',
      name: details.name,
      brand: details.brand ?? '',
      variant: details.variant ?? '',
      category: details.category ?? '',
      // A type typed into the add form was chosen by a person.
      category_source: (details.category ?? '') === '' ? '' : 'household_action',
      ingredient_key: '',
      food_form: details.foodForm ?? '',
      net_quantity: details.netQuantity ?? null,
      net_unit: details.netUnit ?? '',
      drained_quantity: details.drainedQuantity ?? null,
      drained_unit: details.drainedUnit ?? '',
      units_per_pack: details.unitsPerPack ?? null,
      ingredients_text: details.ingredientsText ?? '',
      allergens: '',
      nutrition_json: '',
      storage_instructions: '',
      source_type: details.sourceType ?? 'manual_label',
      source_ref: details.sourceRef ?? '',
      verified_at: occurredAt, // the person confirmed these fields in the form
    },
  };
}

// --- Stock -----------------------------------------------------------------------------------

/** The text that says which dates a stock row has: sorted and without repeats, so order is moot. */
function dateSetKey(
  dates: readonly { kind: string; normalizedDate: string; precision: string }[],
): string {
  const keys = dates.map((date) => `${date.kind}|${date.normalizedDate}|${date.precision}`);
  return [...new Set(keys)].sort().join('\n');
}

/**
 * The existing stock row this add can join, or undefined when it needs a row of its own.
 * Different lots, dates, places and so on never merge, and an item with a serial number is
 * one single thing, so it never joins (and nothing joins it).
 */
function findJoinableStock(
  state: PantryState,
  command: AddCommand,
  productId: string,
): StockRecord | undefined {
  if ((command.serial ?? '') !== '') return undefined;

  const wanted = dateSetKey(
    command.dates.map((date) => ({
      kind: date.dateKind,
      normalizedDate: date.normalizedDate,
      precision: date.precision,
    })),
  );

  return state.stock.find(
    (row) =>
      row.product_id === productId &&
      row.serial === '' &&
      row.manufacturer_lot === (command.manufacturerLot ?? '') &&
      row.location === command.location &&
      row.purchase_date === (command.purchaseDate ?? '') &&
      row.retailer === (command.retailer ?? '') &&
      row.condition === 'not_recorded' &&
      dateSetKey(
        state.dates
          .filter((date) => date.stock_id === row.stock_id)
          .map((date) => ({
            kind: date.date_kind,
            normalizedDate: date.normalized_date,
            precision: date.precision,
          })),
      ) === wanted,
  );
}

function newStockRow(
  command: AddCommand,
  productId: string,
  stockId: string,
  occurredAt: string,
): StockRecord {
  return {
    stock_id: stockId,
    product_id: productId,
    manufacturer_lot: command.manufacturerLot ?? '',
    serial: command.serial ?? '',
    location: command.location,
    purchase_date: command.purchaseDate ?? '',
    retailer: command.retailer ?? '',
    purchase_price: null,
    currency: '',
    package_count: command.quantity,
    condition: 'not_recorded',
    stock_state: 'in_stock',
    last_counted_at: command.mode === 'initial_count' ? occurredAt : '',
    created_at: occurredAt,
  };
}

function buildDateRows(
  dates: readonly DateInput[],
  operationId: string,
  stockId: string,
  occurredAt: string,
): DateRecord[] {
  return dates.map((date, index) => ({
    date_id: `dat_${operationId}_${index + 1}`,
    stock_id: stockId,
    date_kind: date.dateKind,
    raw_label_text: date.rawLabelText ?? '',
    raw_encoded_value: date.rawEncodedValue ?? '',
    normalized_date: date.normalizedDate,
    precision: date.precision,
    source_type: date.sourceType,
    source_ref: '',
    verification_state: 'household_confirmed', // the person confirmed the form
    recorded_at: occurredAt,
  }));
}
