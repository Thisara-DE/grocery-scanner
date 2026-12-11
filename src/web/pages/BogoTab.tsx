// The Publix BOGO tab: this week's buy-one-get-one-free deals, what the pantry already holds of
// each, and a To buy list. Reading an ad from a file is the upload flow's job
// (components/BogoUpload.tsx); this page draws the saved ad and changes its marks.

import { useMemo, useState } from 'react';
import { buildBogoView, isStockBeingChecked, searchBogo, type BogoRow } from '../../domain/bogo';
import { ApiError } from '../api';
import { useBogo } from '../bogo/useBogo';
import { BogoGroups } from '../components/BogoGroups';
import { BogoUpload } from '../components/BogoUpload';
import { BogoToBuyList } from '../components/BogoToBuyList';
import { formatAdDay } from '../dates';
import { messageFor } from '../messages';
import { usePantry } from '../usePantry';
import { usePantryOutlet } from './PantryLayout';

// Publix's weekly ad for the store its site remembers for this browser, from the first page.
const PUBLIX_WEEKLY_AD_URL =
  'https://www.publix.com/savings/weekly-ad?promotionType=1&isSneakPeek=false&langId=1';

export function BogoTab() {
  const { snapshot } = usePantry();
  const { query } = usePantryOutlet();
  const bogo = useBogo(snapshot?.today ?? null);
  const { state } = bogo;
  // The sentence for the latest change that did not go through, or null.
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());

  const ad = state?.ad ?? null;
  // The stock is read from the pantry as it is now, so a scan or a use shows here at once.
  const view = useMemo(
    () =>
      state === null || ad === null || snapshot === null
        ? null
        : buildBogoView(ad, snapshot, snapshot.today, state.uploads),
    [state, ad, snapshot],
  );
  const shown = useMemo(() => (view === null ? null : searchBogo(view, query)), [view, query]);

  /** Runs a change for one item: its buttons wait, and a refusal becomes a sentence. */
  async function run(itemId: string, change: () => Promise<void>) {
    setProblem(null);
    setPending((before) => new Set(before).add(itemId));
    try {
      await change();
    } catch (error) {
      setProblem(messageFor(error instanceof ApiError ? error.code : 'unexpected_response'));
    } finally {
      setPending((before) => {
        const after = new Set(before);
        after.delete(itemId);
        return after;
      });
    }
  }

  const toggleToBuy = (row: BogoRow) =>
    void run(row.item.id, () => bogo.change(row.item.id, { toBuy: row.item.toBuyAt === '' }));
  const tick = (row: BogoRow, bought: boolean) =>
    void run(row.item.id, () => bogo.change(row.item.id, { bought }));
  const remove = (row: BogoRow) => {
    if (!window.confirm(`Remove “${row.item.name}” from this ad? This cannot be undone.`)) return;
    void run(row.item.id, () => bogo.remove(row.item.id));
  };

  // Replacing the ad throws away its To buy list, so the person is asked when items are still on it.
  // Counted from the ad itself: the question must not wait for the pantry to load.
  const notBought =
    view?.notBought ?? ad?.items.filter((item) => item.toBuyAt !== '' && !item.bought).length ?? 0;

  const trimmedQuery = query.trim();
  // Never matched and not being checked: the matcher gave up, or the ad was over before it was saved.
  const stockGivenUp =
    ad !== null &&
    snapshot !== null &&
    state?.uploads === 'on' &&
    ad.matchedAt === '' &&
    !isStockBeingChecked(ad, state.uploads, snapshot.today);

  return (
    <div className="bogo-tab">
      {bogo.status === 'error' && (
        <div className="banner" role="alert">
          <p>{messageFor(bogo.errorCode ?? '')}</p>
          <button type="button" onClick={() => void bogo.reload()}>
            Retry
          </button>
        </div>
      )}
      {problem !== null && (
        <div className="banner" role="alert">
          <p>{problem}</p>
        </div>
      )}

      {state === null ? (
        bogo.status === 'loading' && <p role="status">Loading the weekly ad…</p>
      ) : (
        <>
          <div className="bogo-top">
            {ad !== null && (
              <p className="bogo-cycle">
                {`${formatAdDay(ad.validFrom)} – ${formatAdDay(ad.validTo)}`}
                {ad.storeName !== '' && ` · ${ad.storeName}`}
              </p>
            )}
            {state.uploads === 'on' && <BogoUpload notBought={notBought} onSaved={bogo.apply} />}
          </div>
          {state.uploads === 'on' && (
            // The app cannot fetch or print Publix's page itself: a browser lets no site print
            // another site's page, and Publix refuses automated reading. So it opens the ad for
            // the person, whose own browser saves it as a PDF.
            <div className="bogo-source">
              <a
                className="button secondary"
                href={PUBLIX_WEEKLY_AD_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open the Publix weekly ad
              </a>
              <p className="bogo-quiet">
                Save it as a PDF from the print screen (Ctrl+P on a computer; Share, then Print on a
                phone), then upload it here.
              </p>
            </div>
          )}
          {state.uploads === 'off' && <p>Uploading an ad is not available here.</p>}

          {ad === null ? (
            state.uploads === 'on' && (
              <p>
                No weekly ad yet. Upload this week&apos;s Publix ad as a PDF or as photos, and its
                buy-one-get-one-free deals will be listed here.
              </p>
            )
          ) : view === null || shown === null ? (
            // The ad is here but the pantry is not (yet): stock cannot be drawn without it.
            <p role="status">Loading the pantry…</p>
          ) : (
            <>
              {view.cycle === 'ended' && (
                <p className="notice">This ad ended on {formatAdDay(ad.validTo)}.</p>
              )}
              {view.cycle === 'upcoming' && (
                <p className="notice">This ad starts on {formatAdDay(ad.validFrom)}.</p>
              )}
              {stockGivenUp && (
                <p className="notice">
                  Stock could not be checked against this ad. Everything else works as usual.
                </p>
              )}
              <BogoToBuyList rows={view.toBuy} pending={pending} onTick={tick} />
              {shown.groups.length > 0 ? (
                <BogoGroups
                  groups={shown.groups}
                  expanded={trimmedQuery !== ''}
                  pending={pending}
                  onToggleToBuy={toggleToBuy}
                  onRemove={remove}
                />
              ) : (
                trimmedQuery !== '' && <p>Nothing matches “{trimmedQuery}”.</p>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
