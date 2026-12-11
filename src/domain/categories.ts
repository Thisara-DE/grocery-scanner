// Product types ("Soups", "Frozen meals"): the starting list and the rules for comparing them.
// Pure, like the rest of the domain: no clock, no I/O, and inputs are never changed.

import type { ProductRecord } from './records';

export const STARTING_CATEGORIES: readonly string[] = [
  'Canned vegetables',
  'Canned beans',
  'Canned fruit',
  'Canned fish',
  'Canned meat',
  'Soups',
  'Pasta and grains',
  'Baking',
  'Breakfast and cereal',
  'Snacks',
  'Sauces and condiments',
  'Oils and vinegars',
  'Spices and seasonings',
  'Spreads',
  'Drinks',
  'Coffee and tea',
  'Sweets',
  'Household supplies',
  'Other',
];

/** The type of a product nobody (person or Claude) has sorted yet. */
export const NOT_SORTED = '';

function tidy(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

/** Lower case, trimmed, inner spaces collapsed: two spellings with one key are one type. */
export function categoryKey(text: string): string {
  return tidy(text).toLowerCase();
}

/** Starting list plus every type on a product, one spelling per key (first wins), A to Z. */
export function knownCategories(products: readonly ProductRecord[]): string[] {
  const byKey = new Map<string, string>();
  // The starting list goes first, so its spelling wins over a person's lower-case "soups".
  for (const name of [...STARTING_CATEGORIES, ...products.map((product) => product.category)]) {
    const spelling = tidy(name);
    if (spelling === NOT_SORTED) continue;
    const key = categoryKey(spelling);
    if (!byKey.has(key)) byKey.set(key, spelling);
  }
  return [...byKey.values()].sort((a, b) => a.localeCompare(b));
}

/** The known type with the same key as `text`, spelled the household's way, or undefined for a new type. */
export function findKnownCategory(text: string, known: readonly string[]): string | undefined {
  const key = categoryKey(text);
  if (key === NOT_SORTED) return undefined;
  return known.find((name) => categoryKey(name) === key);
}

/** The known spelling when the key matches; otherwise the text trimmed with spaces collapsed. */
export function canonicalCategory(text: string, known: readonly string[]): string {
  return findKnownCategory(text, known) ?? tidy(text);
}

// A type is shown in the table and sent back by Claude, so only plain label text is allowed:
// no line breaks, no markup, no quotes-and-braces, nothing long enough to hold a sentence of orders.
const USABLE_CATEGORY = /^[\p{L}\p{N}][\p{L}\p{N} &,'()/-]{0,39}$/u;

/** True for 1 to 40 characters on one line: letters, digits, spaces and & , ' ( ) / - only, starting with a letter or digit. */
export function isUsableCategory(text: string): boolean {
  return USABLE_CATEGORY.test(text);
}
