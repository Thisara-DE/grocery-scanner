// The ad's items, one fold-out group per section (Deli, Bakery, ...), each item a row of a list.
// Lists and buttons, not a table: a phone layout can restyle them freely and the roles stay.
// Everything from the ad is drawn as text by React, so a name that looks like markup stays text.

import { useId } from 'react';
import type { BogoRow, BogoView, StockLine } from '../../domain/bogo';

interface Props {
  groups: BogoView['groups'];
  /** True while the search box has text: the groups left open so the matches show. */
  expanded: boolean;
  /** Items with a change on its way: their buttons wait for the answer. */
  pending: ReadonlySet<string>;
  onToggleToBuy(row: BogoRow): void;
  onRemove(row: BogoRow): void;
}

/** "2 Publix Hummus, 1 Publix Hummus Garlic": the lines as one piece of text. */
function describeLines(lines: StockLine[]): string {
  return lines.map((line) => `${line.count} ${line.name}`).join(', ');
}

/** What the pantry holds for the item: the answer, or why there is none yet. */
function StockBlock({ row }: { row: BogoRow }) {
  if (row.stock === 'checking') return <p className="bogo-stock bogo-quiet">Checking stock…</p>;
  if (row.stock === 'not_checked')
    return <p className="bogo-stock bogo-quiet">Stock not checked</p>;
  return (
    <div className="bogo-stock">
      <p className="bogo-have">{row.have > 0 ? `Have ${row.have}` : 'None in stock'}</p>
      {row.same.length > 0 && <p className="bogo-quiet">{describeLines(row.same)}</p>}
      {row.similar.length > 0 && (
        <p className="bogo-quiet">{`Similar: ${describeLines(row.similar)}`}</p>
      )}
    </div>
  );
}

/**
 * One item of the ad: its name, details, savings, stock and buttons. The wishlist draws the same
 * row under a wish, without `onRemove`: a deal is taken off the ad in its group, not from there.
 */
export function DealRow({
  row,
  busy,
  onToggleToBuy,
  onRemove,
}: {
  row: BogoRow;
  busy: boolean;
  onToggleToBuy(row: BogoRow): void;
  /** Draws a Remove button when given. */
  onRemove?(row: BogoRow): void;
}) {
  const { item } = row;
  const nameId = useId();
  return (
    <li className="bogo-row">
      <div className="bogo-main">
        <p id={nameId} className="bogo-name">
          {item.name}
        </p>
        {item.details !== '' && <p className="bogo-quiet">{item.details}</p>}
        {item.savings !== '' && <p className="bogo-savings">{item.savings}</p>}
      </div>
      <StockBlock row={row} />
      {/* The buttons are named "To buy" and "Remove"; the item's name is their description, so
          a screen reader says which item each one belongs to. */}
      <div className="bogo-actions">
        <button
          type="button"
          className="secondary"
          aria-pressed={item.toBuyAt !== ''}
          aria-describedby={nameId}
          disabled={busy}
          onClick={() => onToggleToBuy(row)}
        >
          To buy
        </button>
        {onRemove && (
          <button
            type="button"
            className="secondary"
            aria-describedby={nameId}
            disabled={busy}
            onClick={() => onRemove(row)}
          >
            Remove
          </button>
        )}
      </div>
    </li>
  );
}

export function BogoGroups({ groups, expanded, pending, onToggleToBuy, onRemove }: Props) {
  return (
    <div className="bogo-groups">
      {groups.map((group) => (
        // Groups start folded, so a long ad fits on a phone screen. React sets `open` only when
        // `expanded` changes (a search starts or is cleared), so a group the person opened stays
        // open when the ad reloads.
        <details key={group.name} className="bogo-group" open={expanded}>
          <summary>{`${group.name} (${group.rows.length})`}</summary>
          <ul className="bogo-list">
            {group.rows.map((row) => (
              <DealRow
                key={row.item.id}
                row={row}
                busy={pending.has(row.item.id)}
                onToggleToBuy={onToggleToBuy}
                onRemove={onRemove}
              />
            ))}
          </ul>
        </details>
      ))}
    </div>
  );
}
