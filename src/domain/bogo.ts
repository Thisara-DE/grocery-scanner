// Buy-one-get-one-free items read from a store's weekly ad, and the rules that make them safe to keep.
// Pure, like the rest of the domain: no clock, no I/O, and inputs are never changed.
// The text comes from Claude reading a page, so it is cut, tidied and checked here before it is stored.

import { categoryKey, findKnownCategory, isUsableCategory, knownCategories } from './categories';
import type { ProductRecord } from './records';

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
