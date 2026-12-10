import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  emptyState,
  RECORD_COLUMNS,
  type AttributeRecord,
  type DateRecord,
  type MovementRecord,
  type OperationRecord,
  type ProductRecord,
  type ScanRecord,
  type StockRecord,
} from './records';

// schema.json is the spreadsheet column contract. Read it relative to this file, so the test
// passes no matter which folder it is run from.
const schema = JSON.parse(
  readFileSync(new URL('../../schema.json', import.meta.url), 'utf8'),
) as Record<string, string[]>;

describe('RECORD_COLUMNS', () => {
  it('has exactly the tabs of schema.json, apart from Settings', () => {
    const { Settings, ...recordTabs } = schema;
    expect(Settings).toBeDefined(); // Settings is a real tab, just not a record type
    // Sorted, so the order of the tabs does not matter.
    expect(Object.keys(RECORD_COLUMNS).sort()).toEqual(Object.keys(recordTabs).sort());
  });

  it.each(Object.keys(RECORD_COLUMNS))('lists the %s columns in the schema.json order', (tab) => {
    expect(RECORD_COLUMNS[tab as keyof typeof RECORD_COLUMNS]).toEqual(schema[tab]);
  });
});

// One complete sample per record type. Typing each one as its interface makes the compiler
// reject a sample that misses a field or has an extra one; the test below then checks the
// samples against RECORD_COLUMNS, so a field renamed in only one place fails either way.
const sampleProduct: ProductRecord = {
  product_id: 'p1',
  gtin14: '00012345678905',
  original_barcode: '012345678905',
  barcode_scope: 'global',
  name: 'Chickpeas',
  brand: '',
  variant: '',
  category: '',
  category_source: '',
  ingredient_key: '',
  food_form: '',
  net_quantity: 400,
  net_unit: 'g',
  drained_quantity: null,
  drained_unit: '',
  units_per_pack: null,
  ingredients_text: '',
  allergens: '',
  nutrition_json: '',
  storage_instructions: '',
  source_type: 'manual_label',
  source_ref: '',
  verified_at: '',
};
const sampleStock: StockRecord = {
  stock_id: 's1',
  product_id: 'p1',
  manufacturer_lot: '',
  serial: '',
  location: 'Pantry',
  purchase_date: '',
  retailer: '',
  purchase_price: null,
  currency: '',
  package_count: 2,
  condition: 'not_recorded',
  stock_state: 'in_stock',
  last_counted_at: '',
  created_at: '2027-01-01T00:00:00.000Z',
};
const sampleDate: DateRecord = {
  date_id: 'd1',
  stock_id: 's1',
  date_kind: 'best_before',
  raw_label_text: '',
  raw_encoded_value: '',
  normalized_date: '2027-06-30',
  precision: 'day',
  source_type: 'manual_label',
  source_ref: '',
  verification_state: '',
  recorded_at: '2027-01-01T00:00:00.000Z',
};
const sampleMovement: MovementRecord = {
  movement_id: 'm1',
  operation_id: 'o1',
  stock_id: 's1',
  action: 'add_purchase',
  quantity_delta: 2,
  occurred_at: '2027-01-01T00:00:00.000Z',
  reason: '',
  reverses_movement_id: '',
};
const sampleScan: ScanRecord = {
  scan_id: 'c1',
  operation_id: 'o1',
  stock_id: 's1',
  captured_at: '2027-01-01T00:00:00.000Z',
  raw_received_text: '012345678905',
  detected_syntax: 'upc_a',
  parsed_ai_json: '',
  parse_status: 'parsed',
  device_profile: '',
};
const sampleAttribute: AttributeRecord = {
  observation_id: 'a1',
  entity_type: 'product',
  entity_id: 'p1',
  field_name: 'name',
  raw_value: '',
  normalized_value: '',
  unit: '',
  source_type: '',
  source_ref: '',
  recorded_at: '2027-01-01T00:00:00.000Z',
};
const sampleOperation: OperationRecord = {
  operation_id: 'o1',
  action: 'add',
  occurred_at: '2027-01-01T00:00:00.000Z',
  payload_json: '{}',
};

describe('record interfaces', () => {
  it.each([
    ['Products', sampleProduct],
    ['Stock', sampleStock],
    ['Dates', sampleDate],
    ['Movements', sampleMovement],
    ['Scans', sampleScan],
    ['Attributes', sampleAttribute],
    ['Operations', sampleOperation],
  ] as const)('%s fields and RECORD_COLUMNS list the same names', (tab, sample) => {
    expect(Object.keys(sample).sort()).toEqual([...RECORD_COLUMNS[tab]].sort());
  });
});

describe('emptyState', () => {
  it('has an empty list for every record type', () => {
    expect(emptyState()).toEqual({
      products: [],
      stock: [],
      dates: [],
      movements: [],
      scans: [],
      attributes: [],
      operations: [],
    });
  });

  it('returns a fresh object each time, so one caller cannot change another', () => {
    const first = emptyState();
    first.products.push(sampleProduct);
    expect(emptyState().products).toEqual([]);
  });
});
