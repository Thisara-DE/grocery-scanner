// The Current stock tab: what is in the pantry, grouped by product.
// The list is built here in the browser from the snapshot, using the same domain code as the server.

import { useId, useMemo } from 'react';
import { Link } from 'react-router';
import type { PantryState } from '../../domain/records';
import { buildPantryView, searchPantry, type PantryRow } from '../../domain/view';
import type { PantrySnapshot } from '../../server/service';
import { dateLabel, statusBadge } from '../dates';
import { usePantry } from '../usePantry';
import { usePantryOutlet } from './PantryLayout';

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

function StockRow({ row }: { row: PantryRow }) {
  const badge = statusBadge(row);
  return (
    <li>
      <Link className="stock-row" to={`/stock/${encodeURIComponent(row.stock_id)}`}>
        <span className="stock-location">{row.location}</span>
        <span>Quantity {row.quantity}</span>
        {row.manufacturer_lot !== '' && <span>Lot {row.manufacturer_lot}</span>}
        <span>{dateLabel(row)}</span>
        {badge !== null && (
          <span className={row.date_status === 'passed' ? 'badge badge-passed' : 'badge'}>
            {badge}
          </span>
        )}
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

export function CurrentStockTab() {
  const { snapshot } = usePantry();
  const { query } = usePantryOutlet();

  const allRows = useMemo(() => (snapshot === null ? [] : rowsFrom(snapshot)), [snapshot]);
  const groups = useMemo(() => groupByProduct(searchPantry(allRows, query)), [allRows, query]);

  if (groups.length > 0) {
    return groups.map((group) => <ProductBlock key={group.productId} group={group} />);
  }
  return allRows.length === 0 ? (
    <p>Nothing in the pantry yet.</p>
  ) : (
    <p>Nothing matches “{query.trim()}”.</p>
  );
}
