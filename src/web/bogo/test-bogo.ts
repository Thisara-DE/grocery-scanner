// Shared by the web tests only; no production code imports this file.
// Builds a saved ad the way the server does, from the real domain functions, so a test can never
// use an ad the app could not have produced.

import {
  applyMatches,
  markItem,
  newAd,
  type BogoAd,
  type FoundItem,
  type ItemMatch,
} from '../../domain/bogo';
import type { Wish } from '../../domain/wishlist';
import type { BogoState } from '../../server/bogo-routes';
import type { WishlistState } from '../../server/wishlist-routes';

const SAVED_AT = '2026-12-08T08:00:00.000Z';

/**
 * An ad of the given items (itm_1, itm_2, ... in order), not marked and never matched. A plain
 * name is a Deli item; pass a partial item to set its details, savings or group.
 */
export function bogoAd(
  items: ReadonlyArray<string | Partial<FoundItem>>,
  overrides: Partial<BogoAd> = {},
): BogoAd {
  let next = 0;
  const ad = newAd(
    items.map((entry) => ({
      name: typeof entry === 'string' ? entry : (entry.name ?? 'Item'),
      details: typeof entry === 'string' ? '' : (entry.details ?? ''),
      savings: typeof entry === 'string' ? '' : (entry.savings ?? ''),
      group: typeof entry === 'string' ? 'Deli' : (entry.group ?? 'Deli'),
      page: 1,
    })),
    { storeName: 'Coweta Crossroads', validFrom: '2026-12-09', validTo: '2026-12-15' },
    { adId: 'ad_1', newItemId: () => `itm_${++next}` },
    SAVED_AT,
  );
  return { ...ad, ...overrides };
}

/** The ad with its items marked To buy (and bought) at distinct moments, in the order given. */
export function marked(ad: BogoAd, ...changes: Array<[itemId: string, bought?: boolean]>): BogoAd {
  return changes.reduce(
    (current, [itemId, bought], index) =>
      markItem(current, itemId, { toBuy: true, bought }, `2026-12-08T09:00:0${index}.000Z`),
    ad,
  );
}

/** The ad after the stock was matched: each match names the product ids found for an item. */
export function matched(ad: BogoAd, matches: ItemMatch[]): BogoAd {
  return applyMatches(ad, matches, [], '2026-12-08T10:00:00.000Z');
}

export function bogoState(ad: BogoAd | null, uploads: BogoState['uploads'] = 'on'): BogoState {
  return { uploads, ad };
}

/**
 * A loaded wishlist of the given wishes (wsh_1, wsh_2, ... in order), none checked yet. A plain
 * string is the wish's text; pass a partial wish to set its id, time or answer. Checking is on.
 */
export function wishlistState(
  wishes: ReadonlyArray<string | Partial<Wish>>,
  overrides: Partial<WishlistState> = {},
): WishlistState {
  return {
    available: true,
    checking: 'on',
    wishlist: {
      wishes: wishes.map((entry, index) => ({
        id: `wsh_${index + 1}`,
        text: 'Wish',
        addedAt: '2026-12-08T08:00:00.000Z',
        answer: null,
        ...(typeof entry === 'string' ? { text: entry } : entry),
      })),
      startedAgainAt: '',
      gaveUpAdId: '',
    },
    ...overrides,
  };
}
