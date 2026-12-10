// The read model for the pantry screen: one row per stock row that still has something in it.
// Pure, like apply.ts: `today` is passed in (as 'YYYY-MM-DD') so this never reads a clock.

import { DATE_KIND_VALUES, DATE_PRECISION_VALUES, type DateKind, type DatePrecision } from './gs1';
import type { DateRecord, PantryState } from './records';

export interface PantryRow {
  stock_id: string;
  product_id: string;
  name: string;
  brand: string;
  size_label: string;
  barcode: string;
  location: string;
  /** The product's type; '' when nobody has sorted it yet. */
  category: string;
  quantity: number;
  manufacturer_lot: string;
  earliest_date: { date_kind: DateKind; normalized_date: string; precision: DatePrecision } | null;
  /** The last day `earliest_date` can mean ('YYYY-MM-DD'), so rows can be compared by date. */
  earliest_end: string | null;
  date_unknown: boolean;
  date_status: 'passed' | 'within_30_days' | 'later' | 'none';
  last_counted_at: string;
}

// Only these date kinds say when food should be eaten by. A sell_by date is for the shop,
// and manufactured or packed dates say nothing about when it goes off.
const EATING_DEADLINE_KINDS: readonly DateKind[] = [
  'best_before',
  'use_by',
  'expiry',
  'use_by_or_expiry',
];

const WARNING_DAYS = 30;

type EarliestDate = NonNullable<PantryRow['earliest_date']>;

function isDateKind(value: string): value is DateKind {
  return (DATE_KIND_VALUES as readonly string[]).includes(value);
}

function isDatePrecision(value: string): value is DatePrecision {
  return (DATE_PRECISION_VALUES as readonly string[]).includes(value);
}

/** The last day a date can mean, as 'YYYY-MM-DD': a month ends on its last day, a year on 31 Dec. */
function effectiveEnd(normalizedDate: string, precision: DatePrecision): string {
  if (precision === 'day') return normalizedDate;
  if (precision === 'year') return `${normalizedDate}-12-31`;
  const year = Number(normalizedDate.slice(0, 4));
  const month = Number(normalizedDate.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate(); // day 0 = last day of month
  return `${normalizedDate}-${String(lastDay).padStart(2, '0')}`;
}

function addDays(day: string, days: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`"today" must be YYYY-MM-DD, got "${day}"`);
  const date = new Date(
    Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))),
  );
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The date that comes first among the eating deadlines, or null when there is none. */
function findEarliest(dates: readonly DateRecord[]): { date: EarliestDate; end: string } | null {
  let best: { date: EarliestDate; end: string } | null = null;
  for (const record of dates) {
    const kind = record.date_kind;
    const precision = record.precision;
    if (!isDateKind(kind) || !isDatePrecision(precision)) continue;
    if (!EATING_DEADLINE_KINDS.includes(kind)) continue;

    const end = effectiveEnd(record.normalized_date, precision);
    // Strictly earlier only, so on a tie the date entered first stays.
    if (best === null || end < best.end) {
      best = { date: { date_kind: kind, normalized_date: record.normalized_date, precision }, end };
    }
  }
  return best;
}

function statusFor(end: string | null, today: string, limit: string): PantryRow['date_status'] {
  if (end === null) return 'none';
  if (end < today) return 'passed';
  if (end <= limit) return 'within_30_days';
  return 'later';
}

/** What the pantry screen lists: rows with stock left, sorted by name and then earliest date. */
export function buildPantryView(state: PantryState, today: string): PantryRow[] {
  const limit = addDays(today, WARNING_DAYS);
  const products = new Map(state.products.map((product) => [product.product_id, product]));

  const entries = state.stock
    .filter((stock) => (stock.package_count ?? 0) > 0)
    .map((stock) => {
      const product = products.get(stock.product_id);
      if (!product) {
        throw new Error(`Stock ${stock.stock_id} refers to a missing product ${stock.product_id}`);
      }
      const stockDates = state.dates.filter((date) => date.stock_id === stock.stock_id);
      const earliest = findEarliest(stockDates);
      const hasSize = product.net_quantity !== null && product.net_unit !== '';

      const row: PantryRow = {
        stock_id: stock.stock_id,
        product_id: product.product_id,
        name: product.name,
        brand: product.brand,
        size_label: hasSize ? `${product.net_quantity} ${product.net_unit}` : '',
        barcode: product.original_barcode,
        location: stock.location,
        category: product.category,
        quantity: stock.package_count ?? 0,
        manufacturer_lot: stock.manufacturer_lot,
        earliest_date: earliest?.date ?? null,
        earliest_end: earliest?.end ?? null,
        // Unknown means no date was recorded at all; a sell_by-only stock has a known date.
        date_unknown: stockDates.length === 0,
        date_status: statusFor(earliest?.end ?? null, today, limit),
        last_counted_at: stock.last_counted_at,
      };
      return { row, end: earliest?.end ?? null };
    });

  entries.sort((a, b) => {
    const byName = a.row.name.localeCompare(b.row.name, undefined, { sensitivity: 'accent' });
    if (byName !== 0) return byName;
    if (a.end !== b.end) {
      if (a.end === null) return 1; // no date goes last
      if (b.end === null) return -1;
      return a.end < b.end ? -1 : 1;
    }
    if (a.row.stock_id === b.row.stock_id) return 0;
    return a.row.stock_id < b.row.stock_id ? -1 : 1;
  });

  return entries.map((entry) => entry.row);
}

/** Rows whose name, brand, type, barcode, lot or location contain the query, ignoring case. */
export function searchPantry(rows: PantryRow[], query: string): PantryRow[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [...rows];

  return rows.filter((row) =>
    [row.name, row.brand, row.category, row.barcode, row.manufacturer_lot, row.location].some(
      (field) => field.toLowerCase().includes(needle),
    ),
  );
}
