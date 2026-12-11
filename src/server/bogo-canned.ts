// A page reader for tests and the end-to-end run (BOGO_READER=canned): it never calls Claude and
// has no state. It answers by page number alone, with made-up items, so the picture is ignored.
// Page 2 repeats one item of page 1, to show that merging keeps an item once.

import type { PageReader, PageReading } from './bogo-reader';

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
