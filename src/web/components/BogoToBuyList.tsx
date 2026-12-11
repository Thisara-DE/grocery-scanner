// The To buy list: the items marked To buy, in the order they were marked, as checkboxes.
// A ticked item is one already put in the basket; its line is struck through. The heading counts
// every marked item, ticked or not.

import { useId } from 'react';
import type { BogoRow } from '../../domain/bogo';

interface Props {
  rows: BogoRow[];
  pending: ReadonlySet<string>;
  onTick(row: BogoRow, bought: boolean): void;
}

export function BogoToBuyList({ rows, pending, onTick }: Props) {
  const headingId = useId();
  if (rows.length === 0) return null;
  return (
    <section className="bogo-to-buy" aria-labelledby={headingId}>
      <h2 id={headingId}>{`To buy (${rows.length})`}</h2>
      <ul className="bogo-list">
        {rows.map((row) => {
          const { item } = row;
          return (
            <li key={item.id}>
              <label className="bogo-check">
                <input
                  type="checkbox"
                  // Read as one phrase: without this the name and the details run together.
                  aria-label={item.details === '' ? item.name : `${item.name}, ${item.details}`}
                  checked={item.bought}
                  disabled={pending.has(item.id)}
                  onChange={(event) => onTick(row, event.target.checked)}
                />
                <span>
                  {/* <s> is the line through the text, and tells a screen reader it is struck. */}
                  {item.bought ? <s>{item.name}</s> : <span>{item.name}</span>}
                  {item.details !== '' && <span className="bogo-quiet">{item.details}</span>}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
