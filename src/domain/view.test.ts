import { describe, expect, it } from 'vitest';
import { applyCommand } from './apply';
import { emptyState } from './records';
import { buildPantryView, searchPantry, type PantryRow } from './view';
import {
  CHICKPEAS_BARCODE,
  NOW,
  addCommand,
  bestBefore,
  deepFreeze,
  recountCommand,
  run,
  stk,
  consumeCommand,
  prd,
  setCategoryCommand,
} from './test-helpers';

const TODAY = '2026-12-08';

/** The status of a single stock row whose only date is a best-before date. */
function statusOf(normalizedDate: string, precision: 'day' | 'month' | 'year') {
  const state = run(addCommand(1, { dates: [bestBefore(normalizedDate, precision)] }));
  return buildPantryView(state, TODAY)[0]?.date_status;
}

function namedProduct(name: string, extra: Record<string, unknown> = {}) {
  return { newProduct: { name, ...extra } };
}

describe('buildPantryView: the spec example', () => {
  it('shows two stock rows of one product, with quantities 2 and 3', () => {
    const state = run(
      addCommand(1, { quantity: 2, dates: [bestBefore('2027-06', 'month')] }),
      addCommand(2, { quantity: 3, dates: [bestBefore('2028-03', 'month')] }),
    );
    const rows = buildPantryView(state, TODAY);

    expect(state.products).toHaveLength(1);
    expect(state.stock).toHaveLength(2);
    expect(rows.map((row) => row.quantity)).toEqual([2, 3]);
    expect(rows.map((row) => row.earliest_date?.normalized_date)).toEqual(['2027-06', '2028-03']);
  });

  it('makes the first row 4 when a third add is identical to the first', () => {
    const june = [bestBefore('2027-06', 'month')];
    const state = run(
      addCommand(1, { quantity: 2, dates: june }),
      addCommand(2, { quantity: 3, dates: [bestBefore('2028-03', 'month')] }),
      addCommand(3, { quantity: 2, dates: june }),
    );

    expect(buildPantryView(state, TODAY).map((row) => row.quantity)).toEqual([4, 3]);
  });
});

describe('buildPantryView: row contents', () => {
  it('fills every field of the row', () => {
    const state = run(
      addCommand(1, {
        product: namedProduct('Chickpeas', {
          brand: 'Acme',
          netQuantity: 400,
          netUnit: 'g',
          barcode: CHICKPEAS_BARCODE,
        }),
        quantity: 2,
        location: 'Pantry',
        manufacturerLot: 'A1',
        mode: 'initial_count',
        dates: [{ ...bestBefore('2027-06', 'month'), rawLabelText: 'BB 06/27' }],
      }),
    );

    expect(buildPantryView(state, TODAY)).toEqual<PantryRow[]>([
      {
        stock_id: stk(1),
        product_id: state.products[0]?.product_id ?? '',
        name: 'Chickpeas',
        brand: 'Acme',
        size_label: '400 g',
        barcode: CHICKPEAS_BARCODE,
        location: 'Pantry',
        quantity: 2,
        manufacturer_lot: 'A1',
        category: '',
        earliest_date: { date_kind: 'best_before', normalized_date: '2027-06', precision: 'month' },
        earliest_end: '2027-06-30',
        date_unknown: false,
        date_status: 'later',
        last_counted_at: NOW,
      },
    ]);
  });

  it('leaves the size empty when the quantity or the unit is missing', () => {
    const state = run(
      addCommand(1, { product: namedProduct('A', { netQuantity: 400 }) }),
      addCommand(2, { product: namedProduct('B', { netUnit: 'g' }) }),
      addCommand(3, { product: namedProduct('C') }),
      addCommand(4, { product: namedProduct('D', { netQuantity: 1.5, netUnit: 'kg' }) }),
    );

    expect(buildPantryView(state, TODAY).map((row) => row.size_label)).toEqual([
      '',
      '',
      '',
      '1.5 kg',
    ]);
  });

  it('shows no barcode for a product without one', () => {
    const state = run(addCommand(1, { product: namedProduct('Rice') }));

    expect(buildPantryView(state, TODAY)[0]?.barcode).toBe('');
  });

  it('is empty for an empty pantry', () => {
    expect(buildPantryView(emptyState(), TODAY)).toEqual([]);
  });

  it('throws when a stock row points at a product that does not exist', () => {
    const state = run(addCommand(1));
    state.products = [];

    expect(() => buildPantryView(state, TODAY)).toThrow(/product/);
  });
});

describe('buildPantryView: which rows appear', () => {
  it('drops a row that was used up, and brings it back when it is counted again', () => {
    const depleted = run(addCommand(1), consumeCommand(2, stk(1), 2));
    expect(depleted.stock[0]?.stock_state).toBe('depleted');
    expect(buildPantryView(depleted, TODAY)).toEqual([]);

    const recounted = applyCommand(depleted, recountCommand(3, stk(1), 1), NOW);
    expect(buildPantryView(recounted, TODAY).map((row) => row.quantity)).toEqual([1]);
  });

  it('shows the quantity left after a partial use', () => {
    const state = run(addCommand(1, { quantity: 5 }), consumeCommand(2, stk(1), 2));

    expect(buildPantryView(state, TODAY)[0]?.quantity).toBe(3);
  });
});

describe('buildPantryView: dates', () => {
  it('says "passed" for a month that has ended', () => {
    expect(statusOf('2026-11', 'month')).toBe('passed');
  });

  it('says "within_30_days" for 2026-12-31 when today is 2026-12-08', () => {
    expect(statusOf('2026-12-31', 'day')).toBe('within_30_days');
  });

  it('treats a month as its last day, so the current month is not passed yet', () => {
    expect(statusOf('2026-12', 'month')).toBe('within_30_days');
  });

  it('treats a year as 31 December', () => {
    expect(statusOf('2025', 'year')).toBe('passed');
    expect(statusOf('2026', 'year')).toBe('within_30_days');
    expect(statusOf('2027', 'year')).toBe('later');
  });

  it('puts the edges of the 30-day window in the right group', () => {
    expect(statusOf('2026-12-07', 'day')).toBe('passed');
    expect(statusOf('2026-12-08', 'day')).toBe('within_30_days'); // today is not yet passed
    expect(statusOf('2027-01-07', 'day')).toBe('within_30_days'); // today + 30 days
    expect(statusOf('2027-01-08', 'day')).toBe('later');
  });

  it('counts the 30 days across a leap day', () => {
    const state = run(addCommand(1, { dates: [bestBefore('2028-03-01', 'day')] }));

    expect(buildPantryView(state, '2028-01-31')[0]?.date_status).toBe('within_30_days');
    expect(buildPantryView(state, '2028-01-30')[0]?.date_status).toBe('later');
  });

  it('shows "none" and an unknown date when the stock has no dates at all', () => {
    const [row] = buildPantryView(run(addCommand(1)), TODAY);

    expect(row).toMatchObject({ earliest_date: null, date_unknown: true, date_status: 'none' });
    expect(row?.earliest_end).toBeNull();
  });

  it('gives the last day the earliest date can mean as earliest_end', () => {
    const sellBy = { ...bestBefore('2027-06-30', 'day'), dateKind: 'sell_by' };
    const state = run(
      addCommand(1, { location: 'A', dates: [bestBefore('2027-02', 'month')] }),
      addCommand(2, { location: 'B', dates: [bestBefore('2027', 'year')] }),
      addCommand(3, { location: 'C', dates: [bestBefore('2027-06-20', 'day')] }),
      addCommand(4, { location: 'D', dates: [sellBy] }), // a sell_by date is not an eating deadline
    );

    expect(buildPantryView(state, TODAY).map((row) => row.earliest_end)).toEqual([
      '2027-02-28',
      '2027-06-20',
      '2027-12-31',
      null,
    ]);
  });

  it('carries the product type on the row, empty when nobody sorted it', () => {
    const state = run(
      addCommand(1, { product: namedProduct('Beans') }),
      addCommand(2, { product: namedProduct('Rice') }),
      setCategoryCommand(3, prd(1), 'Canned beans', 'household_action'),
    );

    expect(buildPantryView(state, TODAY).map((row) => row.category)).toEqual(['Canned beans', '']);
  });

  it('keeps a stock with only a sell_by date as "none", but with a known date', () => {
    const state = run(
      addCommand(1, {
        dates: [{ ...bestBefore('2027-06-30', 'day'), dateKind: 'sell_by' }],
      }),
    );
    const [row] = buildPantryView(state, TODAY);

    expect(row).toMatchObject({ earliest_date: null, date_unknown: false, date_status: 'none' });
  });

  it('ignores manufactured, packed and other dates for the earliest date', () => {
    const state = run(
      addCommand(1, {
        dates: [
          { ...bestBefore('2020-01-01', 'day'), dateKind: 'manufactured' },
          { ...bestBefore('2020-02-01', 'day'), dateKind: 'packed' },
          { ...bestBefore('2020-03-01', 'day'), dateKind: 'other' },
          bestBefore('2027-06-30', 'day'),
        ],
      }),
    );

    expect(buildPantryView(state, TODAY)[0]?.earliest_date?.normalized_date).toBe('2027-06-30');
  });

  it('picks the earliest effective date across best_before, use_by and expiry', () => {
    const state = run(
      addCommand(1, {
        dates: [
          bestBefore('2028-03', 'month'),
          { ...bestBefore('2027-06-20', 'day'), dateKind: 'use_by' },
          { ...bestBefore('2027-06', 'month'), dateKind: 'expiry' }, // ends 2027-06-30
          { ...bestBefore('2027-08-01', 'day'), dateKind: 'use_by_or_expiry' },
        ],
      }),
    );

    expect(buildPantryView(state, TODAY)[0]?.earliest_date).toEqual({
      date_kind: 'use_by',
      normalized_date: '2027-06-20',
      precision: 'day',
    });
  });

  it('compares a month by its last day', () => {
    const state = run(
      addCommand(1, {
        dates: [
          { ...bestBefore('2027-06-15', 'day'), dateKind: 'use_by' },
          bestBefore('2027-06', 'month'), // ends 2027-06-30, so it is the later one
        ],
      }),
    );

    expect(buildPantryView(state, TODAY)[0]?.earliest_date?.date_kind).toBe('use_by');
  });
});

describe('buildPantryView: order', () => {
  it('sorts by name without regard to case', () => {
    const state = run(
      addCommand(1, { product: namedProduct('banana') }),
      addCommand(2, { product: namedProduct('Cherry') }),
      addCommand(3, { product: namedProduct('Apple') }),
    );

    expect(buildPantryView(state, TODAY).map((row) => row.name)).toEqual([
      'Apple',
      'banana',
      'Cherry',
    ]);
  });

  it('sorts the same name by earliest date, with unknown dates last', () => {
    const state = run(
      addCommand(1, { location: 'A', dates: [] }),
      addCommand(2, { location: 'B', dates: [bestBefore('2028-03', 'month')] }),
      addCommand(3, { location: 'C', dates: [bestBefore('2027-06', 'month')] }),
    );

    expect(buildPantryView(state, TODAY).map((row) => row.location)).toEqual(['C', 'B', 'A']);
  });

  it('breaks a full tie by stock id, not by the order rows were created', () => {
    const state = run(addCommand(5, { location: 'A' }), addCommand(2, { location: 'B' }));

    expect(buildPantryView(state, TODAY).map((row) => row.stock_id)).toEqual([stk(2), stk(5)]);
  });
});

describe('buildPantryView: purity', () => {
  it('does not change a frozen state', () => {
    const state = deepFreeze(run(addCommand(1, { dates: [bestBefore('2027-06', 'month')] })));

    expect(() => buildPantryView(state, TODAY)).not.toThrow();
  });
});

describe('searchPantry', () => {
  const state = run(
    addCommand(1, {
      product: namedProduct('Chickpeas', { brand: 'Acme', barcode: CHICKPEAS_BARCODE }),
      location: 'Pantry shelf',
      manufacturerLot: 'LOT-77',
    }),
    addCommand(2, {
      product: namedProduct('Lentils', { brand: 'Green Farm', barcode: '4006381333931' }),
      location: 'Cellar',
    }),
  );
  const rows = buildPantryView(state, TODAY);
  const namesFor = (query: string) => searchPantry(rows, query).map((row) => row.name);

  it('returns everything for an empty query', () => {
    expect(searchPantry(rows, '')).toEqual(rows);
    expect(searchPantry(rows, '   ')).toEqual(rows);
  });

  it('matches name, brand, barcode, lot and location without regard to case', () => {
    expect(namesFor('chick')).toEqual(['Chickpeas']);
    expect(namesFor('GREEN farm')).toEqual(['Lentils']);
    expect(namesFor('4006381333931')).toEqual(['Lentils']);
    expect(namesFor('lot-77')).toEqual(['Chickpeas']);
    expect(namesFor('CELLAR')).toEqual(['Lentils']);
  });

  it('keeps the order of the rows and finds several matches', () => {
    expect(namesFor('e')).toEqual(['Chickpeas', 'Lentils']);
  });

  it('returns nothing when nothing matches', () => {
    expect(searchPantry(rows, 'zzz')).toEqual([]);
  });

  it('matches the product type too', () => {
    const sorted = run(
      addCommand(1, { product: namedProduct('Chickpeas') }),
      addCommand(2, { product: namedProduct('Lentils') }),
      setCategoryCommand(3, prd(2), 'Canned beans', 'household_action'),
    );

    expect(searchPantry(buildPantryView(sorted, TODAY), 'CANNED').map((row) => row.name)).toEqual([
      'Lentils',
    ]);
  });
});
