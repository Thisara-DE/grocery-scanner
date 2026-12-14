import { describe, expect, it } from 'vitest';
import { mergeFound } from '../domain/bogo';
import { cannedPageReader, cannedStockMatcher, cannedWishChecker } from './bogo-canned';

const JPEG = Buffer.from('not really a picture');
const CONTEXT = { groups: [], today: '2026-12-10' };

describe('cannedPageReader', () => {
  it('pages 1 and 2 give three distinct items after merging, with the dates on page 1, however often they are read', async () => {
    const reader = cannedPageReader();

    // Read in an odd order and more than once: the reader has no state, so nothing changes.
    const page2 = await reader.read(JPEG, { page: 2, ...CONTEXT });
    const page1 = await reader.read(JPEG, { page: 1, ...CONTEXT });
    await reader.read(JPEG, { page: 1, ...CONTEXT });
    const page1Again = await reader.read(JPEG, { page: 1, ...CONTEXT });

    expect(page1Again).toEqual(page1);
    expect(page1).toMatchObject({
      validFrom: '2026-12-09',
      validTo: '2026-12-15',
      storeName: 'Test Market',
    });
    expect(page2).toMatchObject({ validFrom: null, validTo: null, storeName: null });

    const merged = mergeFound([
      { page: 1, items: page1.items },
      { page: 2, items: page2.items },
    ]);
    expect(merged.map((item) => [item.name, item.group, item.page])).toEqual([
      ['Garden Hummus', 'Deli', 1],
      ['Harbor Potato Chips', 'Snacks', 1],
      ['Mill Road Spaghetti', 'Pasta and grains', 2],
    ]);
  });

  it('finds no items on any other page', async () => {
    const reader = cannedPageReader();

    for (const page of [3, 7, 40]) {
      const reading = await reader.read(JPEG, { page, ...CONTEXT });
      expect(reading.items).toEqual([]);
    }
  });
});

describe('cannedStockMatcher', () => {
  const product = (name: string) => ({ name, brand: '', variant: '', size: '' });

  it('a product with the same name, in any case, is the same; another product ending in the last word is similar', async () => {
    const matcher = cannedStockMatcher();
    const items = [
      { name: 'Garden Hummus', details: '10 oz' },
      { name: 'Harbor Potato Chips', details: '' },
      { name: 'Mill Road Spaghetti', details: '' },
    ];
    const products = [
      product('garden hummus'), // 0: the same as item 0
      product('Corner Hummus'), // 1: similar to item 0
      product('Plain Chips'), // 2: similar to item 1
      product('Harbor Potato Chips'), // 3: the same as item 1
      product('Tomato Soup'), // 4: nothing
    ];

    await expect(matcher.match(items, products)).resolves.toEqual([
      { item: 0, same: [0], similar: [1] },
      { item: 1, same: [3], similar: [2] },
    ]);
  });

  it('has no state: the same question gets the same answer', async () => {
    const matcher = cannedStockMatcher();
    const items = [{ name: 'Garden Hummus', details: '' }];
    const products = [product('Garden Hummus')];
    expect(await matcher.match(items, products)).toEqual(await matcher.match(items, products));
  });
});

describe('cannedWishChecker', () => {
  const items = [
    { name: 'Garden Hummus', details: '10 oz' },
    { name: 'Harbor Potato Chips', details: '8 oz' },
  ];

  it('matches a wish when every word of it is in the name, in any case, and leaves out a wish with no match', async () => {
    const checker = cannedWishChecker();
    await expect(checker.check(['hummus', 'Potato  CHIPS', 'butter'], items)).resolves.toEqual([
      { wish: 0, items: [0] },
      { wish: 1, items: [1] },
    ]);
  });

  it('a wish with some of its words missing from the name does not match', async () => {
    const checker = cannedWishChecker();
    await expect(checker.check(['garden chips'], items)).resolves.toEqual([]);
  });
});
