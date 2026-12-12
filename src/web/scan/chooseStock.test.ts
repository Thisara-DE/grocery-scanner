import { describe, expect, it } from 'vitest';
import { addCommand, bestBefore, consumeCommand, prd, stk } from '../../domain/test-helpers';
import { snapshotFrom } from '../test-snapshot';
import { chooseStock } from './chooseStock';

const CHICKPEAS = '036000291452';
const CHICKPEAS_EAN13 = '0036000291452'; // the same product with a leading 0
const NIDO = '028000033170';

/** A second row of the product made by command 1 (same product, another place). */
function moreOf(n: number, location: string, dates: unknown[]) {
  return addCommand(n, { product: { productId: prd(1) }, location, dates });
}

describe('chooseStock', () => {
  it('chooses the same row for a UPC-A code and its 13-digit form', () => {
    const snapshot = snapshotFrom([addCommand(1)]);

    const fromUpc = chooseStock(snapshot, CHICKPEAS);
    const fromEan = chooseStock(snapshot, CHICKPEAS_EAN13);

    expect(fromUpc).toMatchObject({ kind: 'take', row: { stock_id: stk(1) } });
    expect(fromEan).toEqual(fromUpc);
  });

  it.each([
    ['a bad check digit', '036000291453'],
    ['a store-only EAN-13', '2000000000008'],
    ['a URL', 'https://example.com/chickpeas'],
  ])('says not_product for %s', (_label, raw) => {
    const snapshot = snapshotFrom([addCommand(1)]);

    expect(chooseStock(snapshot, raw)).toEqual({ kind: 'not_product' });
  });

  it('takes the earlier date whatever the location', () => {
    const snapshot = snapshotFrom([
      addCommand(1, { location: 'Kitchen Pantry', dates: [bestBefore('2027-09', 'month')] }),
      moreOf(2, 'Garage', [bestBefore('2027-03', 'month')]),
    ]);

    expect(chooseStock(snapshot, CHICKPEAS)).toMatchObject({
      kind: 'take',
      row: { stock_id: stk(2), location: 'Garage' },
    });
  });

  it('takes a row with a passed date before one with no date', () => {
    const snapshot = snapshotFrom(
      [addCommand(1, { dates: [] }), moreOf(2, 'Garage', [bestBefore('2026-11-30', 'day')])],
      '2026-12-08',
    );

    expect(chooseStock(snapshot, CHICKPEAS)).toMatchObject({ row: { stock_id: stk(2) } });
  });

  it('takes the row the pantry list shows first when two rows have no date', () => {
    const snapshot = snapshotFrom([addCommand(1), moreOf(2, 'Garage', [])]);

    // Equal names and dates: the list falls back to the stock id, so stk(1) is first.
    expect(chooseStock(snapshot, CHICKPEAS)).toMatchObject({ row: { stock_id: stk(1) } });
  });

  it('skips a row whose count is 0', () => {
    const snapshot = snapshotFrom([
      addCommand(1, { dates: [bestBefore('2027-03', 'month')] }),
      moreOf(2, 'Garage', [bestBefore('2027-09', 'month')]),
      consumeCommand(3, stk(1), 2),
    ]);

    expect(chooseStock(snapshot, CHICKPEAS)).toMatchObject({ row: { stock_id: stk(2) } });
  });

  it('says none with the product name when a known product has nothing left', () => {
    const snapshot = snapshotFrom([addCommand(1), consumeCommand(2, stk(1), 2)]);

    expect(chooseStock(snapshot, CHICKPEAS)).toEqual({ kind: 'none', productName: 'Chickpeas' });
  });

  it('says none with null name for a code the pantry has never seen', () => {
    const snapshot = snapshotFrom([addCommand(1)]);

    expect(chooseStock(snapshot, NIDO)).toEqual({ kind: 'none', productName: null });
  });

  it('never matches a product saved with no barcode', () => {
    const snapshot = snapshotFrom([
      addCommand(1, { product: { newProduct: { name: 'Loose salt' } } }),
    ]);

    expect(snapshot.products[0]?.gtin14).toBe('');
    expect(chooseStock(snapshot, CHICKPEAS)).toEqual({ kind: 'none', productName: null });
  });
});
