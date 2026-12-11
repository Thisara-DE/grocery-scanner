// The Current stock table: one row per product per place.
// One markup for every screen width. On a phone the CSS turns each row into a card and reads the
// column name from each cell's data-label, so tests and screen readers see the same page.

import { useId, useState } from 'react';
import { Link } from 'react-router';
import { NOT_SORTED } from '../../domain/categories';
import type { SortColumn, StockTableOrder, StockTableRow } from '../../domain/stock-table';
import type { PantryRow } from '../../domain/view';
import type { SortingStatus } from '../../server/service';
import { dateLabel, statusBadge } from '../dates';

/** The column headings, in order. `sort` is the column the heading's button sorts by. */
const COLUMNS: ReadonlyArray<{ heading: string; sort: SortColumn }> = [
  { heading: 'Product', sort: 'product' },
  { heading: 'Brand and size', sort: 'brand' },
  { heading: 'Place', sort: 'place' },
  { heading: 'Type', sort: 'type' },
  { heading: 'Quantity', sort: 'quantity' },
  { heading: 'Earliest date', sort: 'date' },
];

/** What the Type cell says: the type; else that Claude is still on it; else that it has none. */
export function typeLabel(category: string, productId: string, sorting: SortingStatus): string {
  if (category !== NOT_SORTED) return category;
  // A paused sorter, an off one, or one that has given up on this product will not fill it in.
  if (sorting.state === 'working' && !sorting.gaveUp.includes(productId)) return 'Sorting…';
  return 'Not sorted';
}

function Badge({ row }: { row: PantryRow }) {
  const badge = statusBadge(row);
  if (badge === null) return null;
  return (
    <span className={row.date_status === 'passed' ? 'badge badge-passed' : 'badge'}>{badge}</span>
  );
}

function stockPath(stockId: string): string {
  return `/stock/${encodeURIComponent(stockId)}`;
}

/** One entry of a product in a place: where, how many, which lot, which date. A link to its page. */
function EntryLink({ entry }: { entry: PantryRow }) {
  return (
    <Link className="entry-link" to={stockPath(entry.stock_id)}>
      <span className="stock-location">{entry.location}</span>
      <span>Quantity {entry.quantity}</span>
      {entry.manufacturer_lot !== '' && <span>Lot {entry.manufacturer_lot}</span>}
      <span>{dateLabel(entry)}</span>
      <Badge row={entry} />
    </Link>
  );
}

/** The Product cell: a link when the row is one entry, else a button that lists the entries. */
function ProductCell({ row }: { row: StockTableRow }) {
  const [open, setOpen] = useState(false);
  const listId = useId();

  const [only, ...others] = row.entries;
  if (only !== undefined && others.length === 0) {
    return (
      <td data-label="Product" className="product-cell">
        <Link to={stockPath(only.stock_id)}>{row.name}</Link>
        {/* A search can match the lot, so a one-entry row shows it: no unexplained match. */}
        {only.manufacturer_lot !== '' && (
          <span className="product-lot">Lot {only.manufacturer_lot}</span>
        )}
      </td>
    );
  }
  return (
    <td data-label="Product" className="product-cell">
      <button
        type="button"
        className="secondary entries-toggle"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((wasOpen) => !wasOpen)}
      >
        {row.name} <span className="entry-count">{row.entries.length} entries</span>
      </button>
      {open && (
        <ul id={listId} className="entry-list">
          {row.entries.map((entry) => (
            <li key={entry.stock_id}>
              <EntryLink entry={entry} />
            </li>
          ))}
        </ul>
      )}
    </td>
  );
}

function ariaSortFor(order: StockTableOrder, column: SortColumn) {
  if (order.column !== column) return undefined;
  return order.direction === 'asc' ? 'ascending' : 'descending';
}

interface Props {
  /** Already filtered and sorted. */
  rows: StockTableRow[];
  order: StockTableOrder;
  sorting: SortingStatus;
  onSort(column: SortColumn): void;
}

export function StockTable({ rows, order, sorting, onSort }: Props) {
  return (
    <div className="stock-table-wrap">
      <table className="stock-table" aria-label="Current stock">
        <thead>
          <tr>
            {COLUMNS.map(({ heading, sort }) => (
              <th
                key={sort}
                scope="col"
                className={sort === 'quantity' ? 'num' : undefined}
                aria-sort={ariaSortFor(order, sort)}
              >
                <button type="button" className="sort-button" onClick={() => onSort(sort)}>
                  {heading}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const details = [row.brand, row.size_label].filter((part) => part !== '').join(' · ');
            const type = typeLabel(row.category, row.product_id, sorting);
            return (
              <tr key={row.key}>
                <ProductCell row={row} />
                <td data-label="Brand and size">{details}</td>
                <td data-label="Place">{row.place}</td>
                <td
                  data-label="Type"
                  className={row.category === NOT_SORTED ? 'type-missing' : undefined}
                >
                  {type}
                </td>
                <td data-label="Quantity" className="num">
                  {row.quantity}
                </td>
                <td data-label="Earliest date">
                  <span>{dateLabel(row.dateRow)}</span>
                  <Badge row={row.dateRow} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
