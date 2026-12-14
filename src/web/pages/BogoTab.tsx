// The Publix BOGO tab: this week's buy-one-get-one-free deals, what the pantry already holds of
// each, and a To buy list. Reading an ad from a file is the upload flow's job
// (components/BogoUpload.tsx); this page draws the saved ad and changes its marks.

import { useMemo, useState } from 'react';
import { buildBogoView, isStockBeingChecked, searchBogo, type BogoRow } from '../../domain/bogo';
import { buildWishlistView, searchWishlist, type WishRow } from '../../domain/wishlist';
import { ApiError } from '../api';
import { useBogo } from '../bogo/useBogo';
import { useWishlist } from '../bogo/useWishlist';
import { BogoGroups } from '../components/BogoGroups';
import { BogoUpload } from '../components/BogoUpload';
import { BogoToBuyList } from '../components/BogoToBuyList';
import { BogoWishlist } from '../components/BogoWishlist';
import { formatAdDay } from '../dates';
import { messageFor } from '../messages';
import { usePantry } from '../usePantry';
import { usePantryOutlet } from './PantryLayout';

// Publix's weekly ad for the store its site remembers for this browser, from the first page.
const PUBLIX_WEEKLY_AD_URL =
  'https://www.publix.com/savings/weekly-ad?promotionType=1&isSneakPeek=false&langId=1';

// Failures that say nothing of whether the change was made (no answer came, or the server could not
// read its own list): the request may have gone through, so the tab asks what the server holds.
const UNSURE_CODES: ReadonlySet<string> = new Set(['network_error', 'wishlist_unavailable']);
// Keys the add and notice buttons wait on in `pending`; a wish's own id is the key for its Remove.
const ADD_WISH = 'add-wish';
const DISMISS_NOTICE = 'dismiss-wish-notice';

export function BogoTab() {
  const { snapshot } = usePantry();
  const { query } = usePantryOutlet();
  const bogo = useBogo(snapshot?.today ?? null);
  const { state } = bogo;
  const wishlist = useWishlist(state?.ad ?? null, snapshot?.today ?? null);
  const wishState = wishlist.state;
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

  // The wishlist is read against the ad as the tab draws it, so with an ad saved it waits for the
  // pantry, like the groups. With no ad it needs nothing from the pantry.
  const wishView = useMemo(
    () =>
      wishState === null || (ad !== null && view === null)
        ? null
        : buildWishlistView(
            wishState.wishlist,
            ad,
            view,
            wishState.checking,
            snapshot?.today ?? '',
          ),
    [wishState, ad, view, snapshot],
  );
  const shownWishes = useMemo(
    () => (wishView === null ? null : searchWishlist(wishView, query)),
    [wishView, query],
  );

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

  /**
   * A change to the wishlist, run like an item's. A failure that says nothing of whether it went
   * through is followed by a reload, so the tab shows what the server really holds.
   */
  const changeWishlist = (key: string, change: () => Promise<void>) =>
    run(key, async () => {
      try {
        await change();
      } catch (error) {
        if (error instanceof ApiError && UNSURE_CODES.has(error.code)) await wishlist.reload();
        throw error;
      }
    });
  const addWish = async (text: string): Promise<boolean> => {
    let added = false;
    await changeWishlist(ADD_WISH, async () => {
      await wishlist.add(text);
      added = true;
    });
    return added;
  };
  const removeWish = (row: WishRow) => {
    if (!window.confirm(`Remove “${row.wish.text}” from the wishlist?`)) return;
    void changeWishlist(row.wish.id, () => wishlist.remove(row.wish.id));
  };
  const dismissWishNotice = () => void changeWishlist(DISMISS_NOTICE, wishlist.dismissNotice);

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
      {wishlist.status === 'error' && (
        <div className="banner" role="alert">
          <p>{messageFor(wishlist.errorCode ?? '')}</p>
          <button type="button" onClick={() => void wishlist.reload()}>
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

          {ad === null && state.uploads === 'on' && (
            <p>
              No weekly ad yet. Upload this week&apos;s Publix ad as a PDF or as photos, and its
              buy-one-get-one-free deals will be listed here.
            </p>
          )}

          {wishView !== null && shownWishes !== null && wishState !== null && (
            <BogoWishlist
              view={shownWishes}
              available={wishState.available}
              checkingOff={wishState.checking === 'off'}
              gaveUp={
                wishState.checking === 'on' &&
                wishView.waiting.some((row) => row.state === 'not_checked')
              }
              startedAgain={wishState.wishlist.startedAgainAt !== ''}
              upcomingFrom={wishView.heading === 'upcoming' && ad !== null ? ad.validFrom : null}
              uploadsOn={state.uploads === 'on'}
              searching={trimmedQuery !== ''}
              pending={pending}
              onAdd={addWish}
              onRemove={removeWish}
              onDismissNotice={dismissWishNotice}
              onToggleToBuy={toggleToBuy}
            />
          )}

          {ad === null ? null : view === null || shown === null ? (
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
