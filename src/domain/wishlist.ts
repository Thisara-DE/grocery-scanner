// The household wishlist: things the household is waiting to see on BOGO, and what each weekly ad
// held for them. Pure, like the rest of the domain: no clock, no I/O, and inputs are never changed.
// Every change spreads the old object instead of listing its fields, so a field this code does not
// know (written by a newer version of the app) is carried through and written back.
// Dates and times are ISO text, so plain string order is time order; no Date objects are needed.

import type { BogoAd, BogoRow, BogoView } from './bogo';
import { categoryKey } from './categories';

export const WISHLIST_LIMITS = { textMin: 2, textMax: 80, wishes: 100, dealsPerWish: 10 } as const;

/** What one check of one ad found for a wish: the ids of the ad's items that fit it. */
export interface WishAnswer {
  adId: string;
  itemIds: string[];
  checkedAt: string;
}

export interface Wish {
  id: string;
  text: string;
  addedAt: string;
  /** null until a check has read an ad for this wish. */
  answer: WishAnswer | null;
}

export interface Wishlist {
  wishes: Wish[];
  /** ISO time the file was set aside and started again, or '' (no notice). */
  startedAgainAt: string;
  /** The ad id the checker gave up on, or ''. */
  gaveUpAdId: string;
}

export const EMPTY_WISHLIST: Wishlist = { wishes: [], startedAgainAt: '', gaveUpAdId: '' };

/** A change to the wishlist that cannot be made as asked (see `code`). */
export class WishRuleError extends Error {
  readonly code: 'invalid_wish' | 'duplicate_wish' | 'wishlist_full' | 'unknown_wish';

  constructor(
    code: 'invalid_wish' | 'duplicate_wish' | 'wishlist_full' | 'unknown_wish',
    message: string,
  ) {
    super(message);
    this.name = 'WishRuleError';
    this.code = code;
  }
}

/** Trim, and turn every run of whitespace (newlines and tabs too) into one space. */
export function cleanWishText(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

/** The list with one more wish at the end (so the list is oldest first). */
export function addWish(list: Wishlist, rawText: string, id: string, now: string): Wishlist {
  const text = cleanWishText(rawText);
  // Whole characters, so an emoji counts once.
  const length = Array.from(text).length;
  if (length < WISHLIST_LIMITS.textMin || length > WISHLIST_LIMITS.textMax) {
    throw new WishRuleError(
      'invalid_wish',
      `A wish is ${WISHLIST_LIMITS.textMin} to ${WISHLIST_LIMITS.textMax} characters`,
    );
  }
  const key = categoryKey(text);
  if (list.wishes.some((wish) => categoryKey(wish.text) === key)) {
    throw new WishRuleError('duplicate_wish', 'That is already on the wishlist');
  }
  if (list.wishes.length >= WISHLIST_LIMITS.wishes) {
    throw new WishRuleError('wishlist_full', `The wishlist holds ${WISHLIST_LIMITS.wishes} wishes`);
  }
  const wish: Wish = { id, text, addedAt: now, answer: null };
  // A new wish is a reason to try again, so an earlier "gave up" no longer stands.
  return { ...list, wishes: [...list.wishes, wish], gaveUpAdId: '' };
}

export function removeWish(list: Wishlist, wishId: string): Wishlist {
  if (!list.wishes.some((wish) => wish.id === wishId)) {
    throw new WishRuleError('unknown_wish', `The wishlist has no wish ${wishId}`);
  }
  return { ...list, wishes: list.wishes.filter((wish) => wish.id !== wishId) };
}

/** Clears the "started again" notice. */
export function dismissNotice(list: Wishlist): Wishlist {
  return { ...list, startedAgainAt: '' };
}

/** Wishes with no answer for this ad. [] when ad is null or today > ad.validTo. An upcoming ad counts. */
export function wishesToCheck(list: Wishlist, ad: BogoAd | null, today: string): Wish[] {
  if (ad === null || today > ad.validTo) return [];
  return list.wishes.filter((wish) => wish.answer?.adId !== ad.id);
}

/**
 * Stores the answer to every wish that was checked and is still on the list. A checked wish the
 * answers do not mention has found nothing, which is an answer too. The check ran while the list
 * could still change, so a wish removed meanwhile is skipped and never brought back.
 */
export function applyAnswers(
  list: Wishlist,
  adId: string,
  answers: ReadonlyArray<{ wishId: string; itemIds: readonly string[] }>,
  checkedWishIds: readonly string[],
  now: string,
): Wishlist {
  // The checker may name one wish in several entries; every entry counts, first-seen order kept.
  const found = new Map<string, string[]>();
  for (const { wishId, itemIds } of answers) {
    found.set(wishId, [...(found.get(wishId) ?? []), ...itemIds]);
  }
  const checked = new Set(checkedWishIds);
  return {
    ...list,
    wishes: list.wishes.map((wish) =>
      checked.has(wish.id)
        ? {
            ...wish,
            answer: {
              adId,
              itemIds: [...new Set(found.get(wish.id) ?? [])].slice(
                0,
                WISHLIST_LIMITS.dealsPerWish,
              ),
              checkedAt: now,
            },
          }
        : wish,
    ),
    // A check that worked ends any earlier "gave up".
    gaveUpAdId: '',
  };
}

/** Notes that the checker gave up on this ad, so the tab stops saying "Checking…". */
export function recordGaveUp(list: Wishlist, adId: string): Wishlist {
  return { ...list, gaveUpAdId: adId };
}

// --- What the tab shows -------------------------------------------------------------------------

export type WishState = 'matched' | 'waiting' | 'checking' | 'not_checked';

export interface WishRow {
  wish: Wish;
  state: WishState;
  /** The ad's rows for this wish, in ad order; empty unless the wish is matched. */
  deals: BogoRow[];
}

export interface WishlistView {
  /** 'none': no ad, or the ad has ended. */
  heading: 'this_week' | 'upcoming' | 'none';
  /** In the order added (oldest first). */
  matched: WishRow[];
  /** Newest first. Holds the waiting, checking and not-checked wishes. */
  waiting: WishRow[];
}

function headingOf(ad: BogoAd | null, today: string): WishlistView['heading'] {
  if (ad === null || today > ad.validTo) return 'none';
  return today < ad.validFrom ? 'upcoming' : 'this_week';
}

/** The wishlist as the tab draws it, against the ad as it is now. */
export function buildWishlistView(
  list: Wishlist,
  ad: BogoAd | null,
  bogoView: BogoView | null,
  checking: 'on' | 'off',
  today: string,
): WishlistView {
  const heading = headingOf(ad, today);
  const live = ad !== null && heading !== 'none' ? ad : null;

  const rowsById = new Map<string, BogoRow>();
  for (const group of bogoView?.groups ?? []) {
    for (const row of group.rows) rowsById.set(row.item.id, row);
  }

  const rowOf = (wish: Wish): WishRow => {
    if (live === null) return { wish, state: 'waiting', deals: [] };
    // An answer read from another ad says nothing about this one.
    if (wish.answer !== null && wish.answer.adId === live.id) {
      const wanted = new Set(wish.answer.itemIds);
      // Ad order, and only items still on the ad: the tab's Remove can take a deal off later.
      const deals = live.items.flatMap((item) => {
        const row = wanted.has(item.id) ? rowsById.get(item.id) : undefined;
        return row ? [row] : [];
      });
      return { wish, state: deals.length > 0 ? 'matched' : 'waiting', deals };
    }
    const notChecked = checking === 'off' || list.gaveUpAdId === live.id;
    return { wish, state: notChecked ? 'not_checked' : 'checking', deals: [] };
  };

  const rows = list.wishes.map(rowOf);
  return {
    heading,
    matched: rows.filter((row) => row.state === 'matched'),
    waiting: rows.filter((row) => row.state !== 'matched').reverse(),
  };
}

/** Keeps a row when the query is in the wish text or in a deal's name or details. */
export function searchWishlist(view: WishlistView, query: string): WishlistView {
  const wanted = categoryKey(query);
  if (wanted === '') return view;
  const keep = (row: WishRow): boolean =>
    categoryKey(row.wish.text).includes(wanted) ||
    row.deals.some(
      (deal) =>
        categoryKey(deal.item.name).includes(wanted) ||
        categoryKey(deal.item.details).includes(wanted),
    );
  return { ...view, matched: view.matched.filter(keep), waiting: view.waiting.filter(keep) };
}
