// The household wishlist on the Publix BOGO tab: things the household is waiting to see on BOGO.
// Wishes with a deal in the ad are listed first, each with its deals drawn like the ad's own items
// (the same row, the same To buy mark); the rest wait in a fold of their own. Changes are the
// tab's job: this draws what it is given and says what was asked.
// A wish's text is typed by a person: React draws it as text, so markup in it stays text.

import { useId, useRef, useState, type FormEvent } from 'react';
import type { BogoRow } from '../../domain/bogo';
import { WISHLIST_LIMITS, type WishRow, type WishlistView } from '../../domain/wishlist';
import { formatAdDay } from '../dates';
import { DealRow } from './BogoGroups';

interface BogoWishlistProps {
  /** Already narrowed by the search box. */
  view: WishlistView;
  available: boolean;
  /** state.checking === 'off': the server is not checking wishes against ads. */
  checkingOff: boolean;
  /** Any wish 'not_checked' while checking is on: the checker gave up on this ad. */
  gaveUp: boolean;
  /** wishlist.startedAgainAt !== '': the file could not be read and was set aside. */
  startedAgain: boolean;
  /** ad.validFrom when the heading is 'upcoming'. */
  upcomingFrom: string | null;
  uploadsOn: boolean;
  /** The search box has text. */
  searching: boolean;
  /** Item ids and wish ids with a change in flight: their buttons wait. */
  pending: ReadonlySet<string>;
  /** Resolves true when the wish was added, so the field can clear. */
  onAdd: (text: string) => Promise<boolean>;
  onRemove: (row: WishRow) => void;
  onDismissNotice: () => void;
  onToggleToBuy: (row: BogoRow) => void;
}

/** The wish's text, what is known of it, and its Remove button. */
function WishHead({
  row,
  busy,
  onRemove,
}: {
  row: WishRow;
  busy: boolean;
  onRemove: (row: WishRow) => void;
}) {
  const textId = useId();
  return (
    <div className="bogo-wish-head">
      <div className="bogo-wish-main">
        <p id={textId} className="bogo-name">
          {row.wish.text}
        </p>
        {row.state === 'checking' && <p className="bogo-quiet">Checking…</p>}
        {row.state === 'not_checked' && <p className="bogo-quiet">Not checked</p>}
      </div>
      <button
        type="button"
        className="secondary"
        aria-describedby={textId}
        disabled={busy}
        onClick={() => onRemove(row)}
      >
        Remove
      </button>
    </div>
  );
}

/** The add field and its button. The text stays until the tab says the wish was added. */
function AddWish({ onAdd }: { onAdd: (text: string) => Promise<boolean> }) {
  const fieldId = useId();
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (adding || text.trim() === '') return;
    setAdding(true);
    try {
      if (await onAdd(text)) {
        setText('');
        // The button just went to sleep and took the focus with it: back to the field, for the next.
        field.current?.focus();
      }
    } finally {
      setAdding(false);
    }
  }

  return (
    <form className="bogo-add" onSubmit={(event) => void submit(event)}>
      <label htmlFor={fieldId}>Add an item</label>
      <div className="bogo-add-row">
        <input
          ref={field}
          id={fieldId}
          type="text"
          value={text}
          maxLength={WISHLIST_LIMITS.textMax}
          autoComplete="off"
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" disabled={adding}>
          Add
        </button>
      </div>
    </form>
  );
}

export function BogoWishlist({
  view,
  available,
  checkingOff,
  gaveUp,
  startedAgain,
  upcomingFrom,
  uploadsOn,
  searching,
  pending,
  onAdd,
  onRemove,
  onDismissNotice,
  onToggleToBuy,
}: BogoWishlistProps) {
  const headingId = useId();
  const shown = view.matched.length + view.waiting.length;

  if (!available) {
    return (
      <section className="bogo-wishlist" aria-labelledby={headingId}>
        <h2 id={headingId}>Wishlist</h2>
        <p>The wishlist could not be loaded</p>
      </section>
    );
  }

  const matchedHeading =
    view.heading === 'upcoming' && upcomingFrom !== null
      ? `On BOGO from ${formatAdDay(upcomingFrom)} (${view.matched.length})`
      : `On BOGO this week (${view.matched.length})`;

  return (
    <section className="bogo-wishlist" aria-labelledby={headingId}>
      <h2 id={headingId}>Wishlist</h2>
      <AddWish onAdd={onAdd} />

      {startedAgain && (
        <div className="notice bogo-wish-notice">
          <p>The wishlist could not be read and was started again</p>
          <button type="button" className="secondary" onClick={onDismissNotice}>
            Dismiss
          </button>
        </div>
      )}
      {checkingOff ? (
        <p className="bogo-quiet">Your wishlist is not being checked against the ad here.</p>
      ) : (
        gaveUp && <p className="bogo-quiet">The wishlist could not be checked against this ad.</p>
      )}

      {/* Under a search, an empty view is a search with no match, not an empty list. */}
      {shown === 0 && !searching && (
        <p>Items you are waiting to see on BOGO. Each weekly ad is checked for them.</p>
      )}
      {view.heading === 'none' && shown > 0 && uploadsOn && (
        <p className="bogo-quiet">Upload this week&apos;s ad to check your wishlist.</p>
      )}

      {/* With a live ad the heading is always there and does not fold, even at (0); with no ad
          or an ended one there is nothing to be on, so it is left out. */}
      {view.heading !== 'none' && (
        <div className="bogo-wish-matched">
          <h3>{matchedHeading}</h3>
          {view.matched.length > 0 && (
            <ul className="bogo-wishes">
              {view.matched.map((row) => (
                <li key={row.wish.id} className="bogo-wish">
                  <WishHead row={row} busy={pending.has(row.wish.id)} onRemove={onRemove} />
                  <ul className="bogo-list">
                    {row.deals.map((deal) => (
                      <DealRow
                        key={deal.item.id}
                        row={deal}
                        busy={pending.has(deal.item.id)}
                        onToggleToBuy={onToggleToBuy}
                      />
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {view.waiting.length > 0 && (
        // Closed, so the rest of the tab is not pushed down the page. React sets `open` only when
        // this changes (a search starts or ends, the last match goes), so a fold the person
        // opened or closed stays as it is when the list reloads.
        <details className="bogo-group bogo-waiting" open={searching || view.matched.length === 0}>
          <summary>{`Still waiting (${view.waiting.length})`}</summary>
          <ul className="bogo-list">
            {view.waiting.map((row) => (
              <li key={row.wish.id} className="bogo-wish-row">
                <WishHead row={row} busy={pending.has(row.wish.id)} onRemove={onRemove} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
