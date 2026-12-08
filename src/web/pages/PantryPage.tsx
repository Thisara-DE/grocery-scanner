// The home page: what is in the pantry, grouped by product, with a search box.
// The list is built here in the browser from the snapshot, using the same domain code as the server.

import { useId, useMemo, useState } from 'react';
import { Link } from 'react-router';
import type { PantryState } from '../../domain/records';
import { buildPantryView, searchPantry, type PantryRow } from '../../domain/view';
import type { PantrySnapshot } from '../../server/service';
import { messageFor } from '../messages';
import { usePantry } from '../usePantry';

// A fixed locale, so a date reads the same on every device.
const LOCALE = 'en-GB';

const KIND_LABELS: Record<string, string> = {
  best_before: 'Best before',
  use_by: 'Use by',
  expiry: 'Expires',
  use_by_or_expiry: 'Use by / expiry',
};

type EarliestDate = NonNullable<PantryRow['earliest_date']>;

/** '2027-06-30' -> '30 Jun 2027', '2027-06' -> 'Jun 2027', '2027' -> '2027'. */
function formatDate(normalizedDate: string, precision: EarliestDate['precision']): string {
  const year = Number(normalizedDate.slice(0, 4));
  const month = Number(normalizedDate.slice(5, 7));
  const day = Number(normalizedDate.slice(8, 10));
  // UTC on both sides, so the user's own time zone can never move the date by a day.
  const show = (options: Intl.DateTimeFormatOptions, date: Date) =>
    new Intl.DateTimeFormat(LOCALE, { timeZone: 'UTC', ...options }).format(date);

  if (precision === 'year' && /^\d{4}$/.test(normalizedDate)) return String(year);
  if (precision === 'month' && /^\d{4}-\d{2}$/.test(normalizedDate)) {
    return show({ month: 'short', year: 'numeric' }, new Date(Date.UTC(year, month - 1, 1)));
  }
  if (precision === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(normalizedDate)) {
    const date = new Date(Date.UTC(year, month - 1, day));
    return show({ day: 'numeric', month: 'short', year: 'numeric' }, date);
  }
  // Not the shape we expect: show it as recorded rather than guess.
  return normalizedDate;
}

/** The words for a row's date: "Best before Jun 2027", "Date unknown", ... */
function dateLabel(row: PantryRow): string {
  if (row.earliest_date !== null) {
    const kind = KIND_LABELS[row.earliest_date.date_kind] ?? row.earliest_date.date_kind;
    return `${kind} ${formatDate(row.earliest_date.normalized_date, row.earliest_date.precision)}`;
  }
  if (row.date_unknown) return 'Date unknown';
  // Dates were recorded, but none says when to eat by (for example only a sell-by date).
  return 'No best before or use by date recorded';
}

/** The small badge after the date, or null when the date is far off. */
function statusBadge(row: PantryRow): string | null {
  if (row.date_status === 'within_30_days') return 'Within 30 days';
  if (row.date_status === 'passed' && row.earliest_date !== null) {
    const kind = KIND_LABELS[row.earliest_date.date_kind] ?? row.earliest_date.date_kind;
    return `${kind} passed`;
  }
  return null;
}

interface ProductGroup {
  productId: string;
  name: string;
  brand: string;
  sizeLabel: string;
  total: number;
  rows: PantryRow[];
}

/** One group per product, in the order the rows arrive (already sorted by name and date). */
function groupByProduct(rows: PantryRow[]): ProductGroup[] {
  const groups = new Map<string, ProductGroup>();
  for (const row of rows) {
    const group = groups.get(row.product_id) ?? {
      productId: row.product_id,
      name: row.name,
      brand: row.brand,
      sizeLabel: row.size_label,
      total: 0,
      rows: [],
    };
    group.total += row.quantity;
    group.rows.push(row);
    groups.set(row.product_id, group);
  }
  return [...groups.values()];
}

/** buildPantryView wants a whole PantryState; the snapshot leaves out two lists it never reads. */
function rowsFrom(snapshot: PantrySnapshot): PantryRow[] {
  const state: PantryState = { ...snapshot, attributes: [], operations: [] };
  return buildPantryView(state, snapshot.today);
}

/** '14:05': 24-hour local time. `h23` keeps midnight as 00 (some locales write 24). */
function formatTime(date: Date): string {
  return new Intl.DateTimeFormat(LOCALE, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

function StockRow({ row }: { row: PantryRow }) {
  const badge = statusBadge(row);
  return (
    <li>
      <Link className="stock-row" to={`/stock/${encodeURIComponent(row.stock_id)}`}>
        <span className="stock-location">{row.location}</span>
        <span>Quantity {row.quantity}</span>
        {row.manufacturer_lot !== '' && <span>Lot {row.manufacturer_lot}</span>}
        <span>{dateLabel(row)}</span>
        {badge !== null && <span className="badge">{badge}</span>}
      </Link>
    </li>
  );
}

function ProductBlock({ group }: { group: ProductGroup }) {
  const headingId = useId();
  const details = [group.brand, group.sizeLabel].filter((part) => part !== '').join(' · ');
  return (
    <section className="product" aria-labelledby={headingId}>
      <h2 id={headingId}>{group.name}</h2>
      {details !== '' && <p className="product-details">{details}</p>}
      <p className="product-total">
        <span>{group.total} in stock</span>
        {group.rows.length > 1 && (
          <>
            , <span>{group.rows.length} date groups</span>
          </>
        )}
      </p>
      <ul className="stock-rows">
        {group.rows.map((row) => (
          <StockRow key={row.stock_id} row={row} />
        ))}
      </ul>
    </section>
  );
}

export function PantryPage() {
  const { snapshot, status, loadedAt, errorCode, refresh } = usePantry();
  const [query, setQuery] = useState('');
  const searchId = useId();

  const allRows = useMemo(() => (snapshot === null ? [] : rowsFrom(snapshot)), [snapshot]);
  const groups = useMemo(() => groupByProduct(searchPantry(allRows, query)), [allRows, query]);

  return (
    <>
      <header className="page-header">
        <h1>Pantry</h1>
        <Link className="button" to="/add">
          Add groceries
        </Link>
      </header>

      {status === 'error' && (
        <div className="banner" role="alert">
          <p>{messageFor(errorCode ?? '')}</p>
          <button type="button" onClick={() => void refresh()}>
            Retry
          </button>
        </div>
      )}

      {snapshot === null ? (
        status === 'loading' && <p role="status">Loading the pantry…</p>
      ) : (
        <>
          <div className="search">
            <label htmlFor={searchId}>Search pantry</label>
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {loadedAt !== null && <p className="freshness">Updated {formatTime(loadedAt)}</p>}

          {groups.length > 0 ? (
            groups.map((group) => <ProductBlock key={group.productId} group={group} />)
          ) : allRows.length === 0 ? (
            <p>Nothing in the pantry yet.</p>
          ) : (
            <p>Nothing matches “{query.trim()}”.</p>
          )}
        </>
      )}
    </>
  );
}
