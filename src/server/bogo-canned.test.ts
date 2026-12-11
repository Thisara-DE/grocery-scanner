import { describe, expect, it } from 'vitest';
import { mergeFound } from '../domain/bogo';
import { cannedPageReader } from './bogo-canned';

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
