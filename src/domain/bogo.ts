// Buy-one-get-one-free items read from a store's weekly ad, and the rules that make them safe to keep.
// Pure, like the rest of the domain: no clock, no I/O, and inputs are never changed.
// The text comes from Claude reading a page, so it is cut, tidied and checked here before it is stored.
// Dates and times are ISO text, so plain string order is time order; no Date objects are needed.

import { categoryKey, findKnownCategory, isUsableCategory, knownCategories } from './categories';
import type { PantryState, ProductRecord } from './records';

export const BOGO_LIMITS = {
  name: 120,
  details: 200,
  savings: 60,
  storeName: 80,
  itemsPerPage: 60,
  itemsPerAd: 400,
  pagesPerReading: 40,
} as const;

/** The sections a Publix ad groups its deals under. */
export const BOGO_STORE_GROUPS: readonly string[] = [
  'Deli',
  'Bakery',
  'Meat and seafood',
  'Produce',
  'Dairy and eggs',
  'Frozen',
  'Health and beauty',
  'Baby',
  'Pet',
];

/** The group of an item whose group is missing or not plain label text. */
const OTHER_GROUP = 'Other';

/** One BOGO item as read from a page. */
export interface FoundItem {
  name: string;
  details: string;
  savings: string;
  group: string;
}

/** Pantry types plus store groups, one spelling per categoryKey, A to Z. */
export function bogoGroups(products: readonly ProductRecord[]): string[] {
  const byKey = new Map<string, string>();
  // The pantry's spelling goes first, so a household's "deli" and the ad's "Deli" show as one group.
  for (const name of [...knownCategories(products), ...BOGO_STORE_GROUPS]) {
    const key = categoryKey(name);
    if (!byKey.has(key)) byKey.set(key, name);
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b));
}

/** Trim, collapse inner spaces, and cut to `limit` characters (whole characters, never half an emoji). */
function tidyAndCut(text: string, limit: number): string {
  const tidy = text.trim().replace(/\s+/g, ' ');
  return Array.from(tidy).slice(0, limit).join('').trimEnd();
}

function cleanGroup(group: string, groups: readonly string[]): string {
  // Checked before spaces are collapsed: "Deli\nBakery" must not pass as "Deli Bakery".
  if (/[\r\n]/.test(group.trim())) return OTHER_GROUP;
  const tidy = group.trim().replace(/\s+/g, ' ');
  const known = findKnownCategory(tidy, groups);
  if (known !== undefined) return known;
  return isUsableCategory(tidy) ? tidy : OTHER_GROUP;
}

/** Trimmed, inner spaces collapsed, cut to the limits. null when the name is empty. The group is
 *  the known spelling, or a new one that passes isUsableCategory, or 'Other'. */
export function cleanFoundItem(raw: FoundItem, groups: readonly string[]): FoundItem | null {
  const name = tidyAndCut(raw.name, BOGO_LIMITS.name);
  if (name === '') return null;
  return {
    name,
    details: tidyAndCut(raw.details, BOGO_LIMITS.details),
    savings: tidyAndCut(raw.savings, BOGO_LIMITS.savings),
    group: cleanGroup(raw.group, groups),
  };
}

/** Items in page order; the same name and details (compared by categoryKey) kept once, from the
 *  lowest page; cut at itemsPerAd. */
export function mergeFound(
  pages: ReadonlyArray<{ page: number; items: readonly FoundItem[] }>,
): Array<FoundItem & { page: number }> {
  // Copy before sorting so the caller's array keeps its order; the sort is stable, so items stay in page order.
  const inPageOrder = [...pages].sort((a, b) => a.page - b.page);
  const seen = new Set<string>();
  const merged: Array<FoundItem & { page: number }> = [];
  for (const { page, items } of inPageOrder) {
    for (const found of items) {
      // A page and its repeat on another page may differ in capitals or spacing only.
      const key = `${categoryKey(found.name)}\n${categoryKey(found.details)}`;
      if (seen.has(key)) continue;
      if (merged.length >= BOGO_LIMITS.itemsPerAd) return merged;
      seen.add(key);
      merged.push({ ...found, page });
    }
  }
  return merged;
}

/** A real calendar date written YYYY-MM-DD. */
export function isIsoDate(text: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  // Date rolls 2026-02-30 over to March, so a date that survives the round trip is a real one.
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

// --- The saved ad and its To buy marks ----------------------------------------------------------

/** One BOGO item in a saved ad, with the pantry products it matches and the household's marks. */
export interface BogoItem extends FoundItem {
  id: string;
  page: number;
  sameProductIds: string[];
  similarProductIds: string[];
  /** When it was marked To buy (ISO), or '' when it is not marked. */
  toBuyAt: string;
  bought: boolean;
}

export interface BogoAd {
  id: string;
  storeName: string;
  validFrom: string;
  validTo: string;
  savedAt: string;
  items: BogoItem[];
  /** When the stock was last matched (ISO), or '' when it never was. */
  matchedAt: string;
  matchGaveUp: boolean;
  matchSeenProductIds: string[];
}

/** A change to the ad that cannot be made as asked (see `code`). */
export class BogoRuleError extends Error {
  readonly code: 'unknown_item';

  constructor(code: 'unknown_item', message: string) {
    super(message);
    this.name = 'BogoRuleError';
    this.code = code;
  }
}

/** The pantry products found for one item: the same product, or one that is only alike. */
export interface ItemMatch {
  itemId: string;
  same: string[];
  similar: string[];
}

/** A new ad from the items found: every item gets an id, no marks, and the stock is not matched yet. */
export function newAd(
  items: Array<FoundItem & { page: number }>,
  details: { storeName: string; validFrom: string; validTo: string },
  ids: { adId: string; newItemId: () => string },
  at: string,
): BogoAd {
  return {
    id: ids.adId,
    storeName: details.storeName,
    validFrom: details.validFrom,
    validTo: details.validTo,
    savedAt: at,
    // Copied field by field, so nothing extra on a found item ends up in the saved file.
    items: items.map((found) => ({
      id: ids.newItemId(),
      page: found.page,
      name: found.name,
      details: found.details,
      savings: found.savings,
      group: found.group,
      sameProductIds: [],
      similarProductIds: [],
      toBuyAt: '',
      bought: false,
    })),
    matchedAt: '',
    matchGaveUp: false,
    matchSeenProductIds: [],
  };
}

function requireItem(ad: BogoAd, itemId: string): BogoItem {
  const found = ad.items.find((entry) => entry.id === itemId);
  if (!found) throw new BogoRuleError('unknown_item', `The ad has no item ${itemId}`);
  return found;
}

/** toBuy false also clears bought; bought true on an unmarked item marks it. */
export function markItem(
  ad: BogoAd,
  itemId: string,
  change: { toBuy?: boolean; bought?: boolean },
  at: string,
): BogoAd {
  const current = requireItem(ad, itemId);
  let toBuyAt = current.toBuyAt;
  let bought = current.bought;

  if (change.toBuy === false) {
    toBuyAt = '';
    bought = false;
  } else {
    if (change.bought !== undefined) bought = change.bought;
    // The first mark's time is kept, because it sets the item's place in the To buy list.
    if ((change.toBuy === true || change.bought === true) && toBuyAt === '') toBuyAt = at;
  }
  // Only a marked item can be bought.
  if (toBuyAt === '') bought = false;

  return {
    ...ad,
    items: ad.items.map((entry) => (entry.id === itemId ? { ...entry, toBuyAt, bought } : entry)),
  };
}

export function removeItem(ad: BogoAd, itemId: string): BogoAd {
  requireItem(ad, itemId);
  return { ...ad, items: ad.items.filter((entry) => entry.id !== itemId) };
}

/** Keeps only ids of known items; a product in both lists counts as the same. Never touches marks. */
export function applyMatches(
  ad: BogoAd,
  matches: readonly ItemMatch[],
  seenProductIds: readonly string[],
  at: string,
): BogoAd {
  // The match ran while the ad could still change, so answers for items removed since are dropped.
  const known = new Set(ad.items.map((entry) => entry.id));
  const found = new Map<string, { same: Set<string>; similar: Set<string> }>();
  for (const { itemId, same, similar } of matches) {
    if (!known.has(itemId)) continue;
    const entry = found.get(itemId) ?? { same: new Set<string>(), similar: new Set<string>() };
    for (const productId of same) entry.same.add(productId);
    for (const productId of similar) entry.similar.add(productId);
    found.set(itemId, entry);
  }

  return {
    ...ad,
    // Every item gets this match's answer, so a product that no longer matches disappears.
    items: ad.items.map((entry) => {
      const result = found.get(entry.id);
      return {
        ...entry,
        sameProductIds: result ? [...result.same] : [],
        similarProductIds: result ? [...result.similar].filter((id) => !result.same.has(id)) : [],
      };
    }),
    matchedAt: at,
    // A match that worked ends any earlier "gave up".
    matchGaveUp: false,
    matchSeenProductIds: [...new Set(seenProductIds)],
  };
}

/** True when the ad has not ended and was never matched, or a product in stock was not seen. */
export function needsMatch(
  ad: BogoAd,
  inStockProductIds: readonly string[],
  today: string,
): boolean {
  if (today > ad.validTo) return false;
  if (ad.matchedAt === '') return true;
  const seen = new Set(ad.matchSeenProductIds);
  return inStockProductIds.some((productId) => !seen.has(productId));
}

/**
 * True while "Checking stock…" is honest: the stock was never matched, the matcher has not given
 * up, matching is on, and `needsMatch` says it will still run (an ad that is over is never matched).
 * The tab's row line and its reload loop both ask this, so neither can wait for an answer that
 * will not come.
 */
export function isStockBeingChecked(ad: BogoAd, matching: 'on' | 'off', today: string): boolean {
  return matching === 'on' && ad.matchedAt === '' && !ad.matchGaveUp && needsMatch(ad, [], today);
}

// --- What the tab shows -------------------------------------------------------------------------

export type CycleState = 'upcoming' | 'current' | 'ended';

export interface StockLine {
  productId: string;
  name: string;
  count: number;
}

export interface BogoRow {
  item: BogoItem;
  stock: 'checking' | 'not_checked' | 'checked';
  /** The total of the `same` lines; similar products are never added. */
  have: number;
  same: StockLine[];
  similar: StockLine[];
}

export interface BogoView {
  cycle: CycleState;
  /** A to Z with Other last; rows by name. */
  groups: Array<{ name: string; rows: BogoRow[] }>;
  /** In the order marked. */
  toBuy: BogoRow[];
  notBought: number;
}

function cycleOf(ad: BogoAd, today: string): CycleState {
  if (today < ad.validFrom) return 'upcoming';
  return today > ad.validTo ? 'ended' : 'current';
}

/** Packages in stock per product, counted the way buildPantryView counts them. */
function stockCounts(stock: PantryState['stock']): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of stock) {
    const count = row.package_count ?? 0;
    if (count > 0) counts.set(row.product_id, (counts.get(row.product_id) ?? 0) + count);
  }
  return counts;
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b);
}

/** The ad as the tab draws it, with stock read from the pantry as it is now. */
export function buildBogoView(
  ad: BogoAd,
  pantry: Pick<PantryState, 'products' | 'stock'>,
  today: string,
  matching: 'on' | 'off',
): BogoView {
  const names = new Map(pantry.products.map((product) => [product.product_id, product.name]));
  const counts = stockCounts(pantry.stock);
  const stock: BogoRow['stock'] =
    ad.matchedAt !== ''
      ? 'checked'
      : isStockBeingChecked(ad, matching, today)
        ? 'checking'
        : 'not_checked';

  // A product that is gone, or used up since the match, has no line instead of a line saying 0.
  const linesOf = (productIds: readonly string[]): StockLine[] =>
    productIds.flatMap((productId) => {
      const name = names.get(productId);
      const count = counts.get(productId) ?? 0;
      return name === undefined || count <= 0 ? [] : [{ productId, name, count }];
    });

  const rows = new Map<string, BogoRow>();
  for (const item of ad.items) {
    const same = linesOf(item.sameProductIds);
    rows.set(item.id, {
      item,
      stock,
      have: same.reduce((sum, line) => sum + line.count, 0),
      same,
      similar: linesOf(item.similarProductIds),
    });
  }

  // One group per categoryKey, named by the first spelling met.
  const groups = new Map<string, { name: string; rows: BogoRow[] }>();
  for (const row of rows.values()) {
    const key = categoryKey(row.item.group);
    const group = groups.get(key) ?? { name: row.item.group, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  const ordered = [...groups.entries()]
    .sort(([keyA, a], [keyB, b]) => {
      const otherA = keyA === categoryKey(OTHER_GROUP);
      const otherB = keyB === categoryKey(OTHER_GROUP);
      return otherA === otherB ? compareText(a.name, b.name) : otherA ? 1 : -1;
    })
    .map(([, group]) => ({
      name: group.name,
      rows: group.rows.sort((a, b) => compareText(a.item.name, b.item.name)),
    }));

  // The sort is stable, so items marked in the same instant stay in the ad's order.
  const toBuy = [...rows.values()]
    .filter((row) => row.item.toBuyAt !== '')
    .sort((a, b) =>
      a.item.toBuyAt < b.item.toBuyAt ? -1 : a.item.toBuyAt > b.item.toBuyAt ? 1 : 0,
    );

  return {
    cycle: cycleOf(ad, today),
    groups: ordered,
    toBuy,
    notBought: toBuy.filter((row) => !row.item.bought).length,
  };
}

/** Narrows the groups by name and details; the To buy list is left whole. */
export function searchBogo(view: BogoView, query: string): BogoView {
  const wanted = categoryKey(query);
  if (wanted === '') return view;
  const groups = view.groups
    .map((group) => ({
      name: group.name,
      rows: group.rows.filter(
        (row) =>
          categoryKey(row.item.name).includes(wanted) ||
          categoryKey(row.item.details).includes(wanted),
      ),
    }))
    .filter((group) => group.rows.length > 0);
  return { ...view, groups };
}
