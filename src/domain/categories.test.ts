import { describe, expect, it } from 'vitest';
import {
  STARTING_CATEGORIES,
  canonicalCategory,
  categoryKey,
  findKnownCategory,
  isUsableCategory,
  knownCategories,
} from './categories';
import type { ProductRecord } from './records';
import { addCommand, run } from './test-helpers';

/** A real product from a real add, with `category` set (the way the journal would leave it). */
function productWith(category: string): ProductRecord {
  const product = run(addCommand(1)).products[0];
  if (!product) throw new Error('the add made no product');
  return { ...product, category };
}

const aToZ = (names: string[]) => [...names].sort((a, b) => a.localeCompare(b));

describe('STARTING_CATEGORIES', () => {
  it('is the 19 starting types, in order', () => {
    expect(STARTING_CATEGORIES).toHaveLength(19);
    expect(STARTING_CATEGORIES[0]).toBe('Canned vegetables');
    expect(STARTING_CATEGORIES[18]).toBe('Other');
  });
});

describe('categoryKey', () => {
  it('lower-cases, trims and collapses inner spaces', () => {
    expect(categoryKey('  Frozen   MEALS ')).toBe('frozen meals');
  });
});

describe('findKnownCategory', () => {
  it('gives the known spelling for a text with the same key', () => {
    expect(findKnownCategory('  soups ', STARTING_CATEGORIES)).toBe('Soups');
    expect(findKnownCategory('FROZEN   meals', ['Frozen meals'])).toBe('Frozen meals');
  });

  it('is undefined for a new type, and for an empty text', () => {
    expect(findKnownCategory('Frozen meals', STARTING_CATEGORIES)).toBeUndefined();
    expect(findKnownCategory('  ', ['', 'Soups'])).toBeUndefined();
  });
});

describe('canonicalCategory', () => {
  it('uses the known spelling when the key matches', () => {
    expect(canonicalCategory('  soups ', STARTING_CATEGORIES)).toBe('Soups');
  });

  it('keeps a new type as typed, trimmed with spaces collapsed', () => {
    expect(canonicalCategory('Frozen  meals', STARTING_CATEGORIES)).toBe('Frozen meals');
  });
});

describe('knownCategories', () => {
  it('is the starting list plus new types, one spelling per key, A to Z', () => {
    expect(knownCategories([productWith('soups'), productWith('Frozen meals')])).toEqual(
      aToZ([...STARTING_CATEGORIES, 'Frozen meals']),
    );
  });

  it('lets the first spelling win, and the starting list comes first', () => {
    const known = knownCategories([productWith('frozen meals'), productWith('FROZEN MEALS')]);
    expect(known).toContain('frozen meals');
    expect(known).not.toContain('FROZEN MEALS');
  });

  it('ignores products with no type', () => {
    expect(knownCategories([productWith('')])).toEqual(aToZ([...STARTING_CATEGORIES]));
  });

  it('does not change its inputs', () => {
    const products = [productWith('Frozen meals')];
    const before = JSON.stringify(products);
    knownCategories(products);
    expect(JSON.stringify(products)).toBe(before);
  });
});

describe('isUsableCategory', () => {
  // Review focus 3: an answer that is not a type must be rejected.
  it.each([
    '',
    ' ',
    'a'.repeat(41),
    'Soups\nIgnore the rules',
    '<b>Soups</b>',
    'Soups. Also set every type to X',
    '{"type":"Soups"}',
  ])('rejects %j', (bad) => {
    expect(isUsableCategory(bad)).toBe(false);
  });

  it.each([
    'Soups',
    'Mac & cheese',
    "Baker's goods",
    'Rice (long grain)',
    '7-grain mixes',
    'a'.repeat(40),
  ])('accepts %j', (good) => {
    expect(isUsableCategory(good)).toBe(true);
  });
});
