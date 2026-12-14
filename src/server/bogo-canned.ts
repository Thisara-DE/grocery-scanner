// A page reader and a stock matcher for tests and the end-to-end run (BOGO_READER=canned): they never
// call Claude and have no state. The reader answers by page number alone, with made-up items, so the
// picture is ignored. Page 2 repeats one item of page 1, to show that merging keeps an item once.

import type {
  MatchItem,
  MatchProduct,
  PageReader,
  PageReading,
  StockMatcher,
  WishChecker,
} from './bogo-reader';

const BUY_ONE = 'Buy 1 Get 1 Free';

const PAGE_1: PageReading = {
  validFrom: '2026-12-09',
  validTo: '2026-12-15',
  storeName: 'Test Market',
  items: [
    { name: 'Garden Hummus', details: '10 oz', savings: BUY_ONE, group: 'Deli' },
    { name: 'Harbor Potato Chips', details: '8 oz', savings: BUY_ONE, group: 'Snacks' },
  ],
};

const PAGE_2: PageReading = {
  validFrom: null,
  validTo: null,
  storeName: null,
  items: [
    { name: 'Garden Hummus', details: '10 oz', savings: BUY_ONE, group: 'Deli' },
    { name: 'Mill Road Spaghetti', details: '16 oz', savings: BUY_ONE, group: 'Pasta and grains' },
  ],
};

export function cannedPageReader(): PageReader {
  return {
    read(_jpeg, { page }) {
      // A copy each time, so a caller that changes its answer cannot change the next one.
      if (page === 1) return Promise.resolve(structuredClone(PAGE_1));
      if (page === 2) return Promise.resolve(structuredClone(PAGE_2));
      return Promise.resolve({ validFrom: null, validTo: null, storeName: null, items: [] });
    },
  };
}

const lower = (text: string) => text.toLowerCase();

/**
 * A product with the item's name, in any case, is the same. Another product whose name ends with the
 * item's last word is similar (a hummus for a hummus). Only items with a match are in the answer.
 */
export function cannedStockMatcher(): StockMatcher {
  return {
    match(items: readonly MatchItem[], products: readonly MatchProduct[]) {
      const answer: Array<{ item: number; same: number[]; similar: number[] }> = [];
      items.forEach((item, itemIndex) => {
        const name = lower(item.name.trim());
        const lastWord = name.split(/\s+/).pop() ?? '';
        const same: number[] = [];
        const similar: number[] = [];
        products.forEach((product, productIndex) => {
          const productName = lower(product.name.trim());
          if (productName === name) same.push(productIndex);
          else if (lastWord !== '' && productName.endsWith(lastWord)) similar.push(productIndex);
        });
        if (same.length > 0 || similar.length > 0) answer.push({ item: itemIndex, same, similar });
      });
      return Promise.resolve(answer);
    },
  };
}

/**
 * A wish matches an item when every word of the wish is a word of the item's name, in any case.
 * Only wishes with a match are in the answer.
 */
export function cannedWishChecker(): WishChecker {
  return {
    check(wishes: readonly string[], items: readonly MatchItem[]) {
      const words = (text: string) =>
        lower(text)
          .split(/\s+/)
          .filter((word) => word !== '');
      const itemWords = items.map((item) => new Set(words(item.name)));
      const answer: Array<{ wish: number; items: number[] }> = [];
      wishes.forEach((wish, wishIndex) => {
        const wanted = words(wish);
        if (wanted.length === 0) return;
        const matching: number[] = [];
        itemWords.forEach((have, itemIndex) => {
          if (wanted.every((word) => have.has(word))) matching.push(itemIndex);
        });
        if (matching.length > 0) answer.push({ wish: wishIndex, items: matching });
      });
      return Promise.resolve(answer);
    },
  };
}
