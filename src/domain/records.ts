// One interface per spreadsheet tab. Field names are the schema.json column names, verbatim.
// Unknown text is '' and unknown numbers are null: we never invent a value.

export interface ProductRecord {
  product_id: string;
  gtin14: string;
  original_barcode: string;
  barcode_scope: string;
  name: string;
  brand: string;
  variant: string;
  category: string;
  ingredient_key: string;
  food_form: string;
  net_quantity: number | null;
  net_unit: string;
  drained_quantity: number | null;
  drained_unit: string;
  units_per_pack: number | null;
  ingredients_text: string;
  allergens: string;
  nutrition_json: string;
  storage_instructions: string;
  source_type: string;
  source_ref: string;
  verified_at: string;
}

export interface StockRecord {
  stock_id: string;
  product_id: string;
  manufacturer_lot: string;
  serial: string;
  location: string;
  purchase_date: string;
  retailer: string;
  purchase_price: number | null;
  currency: string;
  package_count: number | null;
  condition: 'not_recorded' | 'good' | 'dented' | 'damaged';
  stock_state: 'in_stock' | 'depleted';
  last_counted_at: string;
  created_at: string;
}

export interface DateRecord {
  date_id: string;
  stock_id: string;
  date_kind: string;
  raw_label_text: string;
  raw_encoded_value: string;
  normalized_date: string;
  precision: string;
  source_type: string;
  source_ref: string;
  verification_state: string;
  recorded_at: string;
}

export interface MovementRecord {
  movement_id: string;
  operation_id: string;
  stock_id: string;
  action: 'add_purchase' | 'add_initial_count' | 'use' | 'discard' | 'donate' | 'recount' | 'undo';
  quantity_delta: number | null;
  occurred_at: string;
  reason: string;
  reverses_movement_id: string;
}

export interface ScanRecord {
  scan_id: string;
  operation_id: string;
  stock_id: string;
  captured_at: string;
  raw_received_text: string;
  detected_syntax: string;
  parsed_ai_json: string;
  parse_status: string;
  device_profile: string;
}

// Stays empty in this plan: every GS1 element is kept in Scans.parsed_ai_json instead.
export interface AttributeRecord {
  observation_id: string;
  entity_type: string;
  entity_id: string;
  field_name: string;
  raw_value: string;
  normalized_value: string;
  unit: string;
  source_type: string;
  source_ref: string;
  recorded_at: string;
}

export interface OperationRecord {
  operation_id: string;
  action: string;
  occurred_at: string;
  payload_json: string;
}

/** Everything the app knows, as one list per spreadsheet tab. */
export interface PantryState {
  products: ProductRecord[];
  stock: StockRecord[];
  dates: DateRecord[];
  movements: MovementRecord[];
  scans: ScanRecord[];
  attributes: AttributeRecord[];
  operations: OperationRecord[];
}

export function emptyState(): PantryState {
  return {
    products: [],
    stock: [],
    dates: [],
    movements: [],
    scans: [],
    attributes: [],
    operations: [],
  };
}

// The column order of each tab, as in schema.json. Typing each list as keys of its interface
// means a column that is not a field fails to compile; records.test.ts checks the other way
// round (a field that is not a column) and the match with schema.json itself.
export const RECORD_COLUMNS = {
  Products: [
    'product_id',
    'gtin14',
    'original_barcode',
    'barcode_scope',
    'name',
    'brand',
    'variant',
    'category',
    'ingredient_key',
    'food_form',
    'net_quantity',
    'net_unit',
    'drained_quantity',
    'drained_unit',
    'units_per_pack',
    'ingredients_text',
    'allergens',
    'nutrition_json',
    'storage_instructions',
    'source_type',
    'source_ref',
    'verified_at',
  ],
  Stock: [
    'stock_id',
    'product_id',
    'manufacturer_lot',
    'serial',
    'location',
    'purchase_date',
    'retailer',
    'purchase_price',
    'currency',
    'package_count',
    'condition',
    'stock_state',
    'last_counted_at',
    'created_at',
  ],
  Dates: [
    'date_id',
    'stock_id',
    'date_kind',
    'raw_label_text',
    'raw_encoded_value',
    'normalized_date',
    'precision',
    'source_type',
    'source_ref',
    'verification_state',
    'recorded_at',
  ],
  Movements: [
    'movement_id',
    'operation_id',
    'stock_id',
    'action',
    'quantity_delta',
    'occurred_at',
    'reason',
    'reverses_movement_id',
  ],
  Scans: [
    'scan_id',
    'operation_id',
    'stock_id',
    'captured_at',
    'raw_received_text',
    'detected_syntax',
    'parsed_ai_json',
    'parse_status',
    'device_profile',
  ],
  Attributes: [
    'observation_id',
    'entity_type',
    'entity_id',
    'field_name',
    'raw_value',
    'normalized_value',
    'unit',
    'source_type',
    'source_ref',
    'recorded_at',
  ],
  Operations: ['operation_id', 'action', 'occurred_at', 'payload_json'],
} as const satisfies {
  Products: readonly (keyof ProductRecord)[];
  Stock: readonly (keyof StockRecord)[];
  Dates: readonly (keyof DateRecord)[];
  Movements: readonly (keyof MovementRecord)[];
  Scans: readonly (keyof ScanRecord)[];
  Attributes: readonly (keyof AttributeRecord)[];
  Operations: readonly (keyof OperationRecord)[];
};
