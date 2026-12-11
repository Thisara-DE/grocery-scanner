import { describe, expect, it } from 'vitest';
import {
  buildStockTable,
  filterStockTable,
  placesIn,
  sortStockTable,
  typesIn,
  type SortColumn,
  type StockTableRow,
} from './stock-table';
import { buildPantryView } from './view';
import {
  addCommand,
  bestBefore,
  deepFreeze,
  prd,
  run,
  setCategoryCommand,
  stk,
} from './test-helpers';

const TODAY = '2026-12-08';

function tableFor(...commands: Parameters<typeof run>): StockTableRow[] {
  return buildStockTable(buildPantryView(run(...commands), TODAY));
}

function namedProduct(name: string, extra: Record<string, unknown> = {}) {
  return { newProduct: { name, ...extra } };
}

/** "Name/Place" for each row, so an expected order reads at a glance. */
function ids(table: readonly StockTableRow[]): string[] {
  return table.map((row) => `${row.name}/${row.place}`);
}

describe('buildStockTable', () => {
  it('two date groups of one product in one place become one row with the total and the earlier date', () => {
    const [row, ...others] = tableFor(
      addCommand(1, { quantity: 2, dates: [bestBefore('2028-03', 'month')] }),
      addCommand(2, { quantity: 3, dates: [bestBefore('2027-06', 'month')] }),
    );

    expect(others).toEqual([]);
    expect(row?.quantity).toBe(5);
    expect(row?.entries).toHaveLength(2);
    expect(row?.dateRow.stock_id).toBe(stk(2)); // the June entry
    expect(row?.key).toBe(`${prd(1)}|kitchen pantry`);
  });

  it('the same product in two places is two rows', () => {
    const table = tableFor(
      addCommand(1, { location: 'Pantry' }),
      addCommand(2, { location: 'Basement', product: { productId: prd(1) } }),
    );

    expect(ids(table)).toEqual(['Chickpeas/Pantry', 'Chickpeas/Basement']);
    expect(table.map((row) => row.quantity)).toEqual([2, 2]);
  });

  it('places that differ only by capitals or spaces are one row and one filter button', () => {
    const table = tableFor(
      addCommand(1, { location: 'Basement', quantity: 2 }),
      addCommand(2, { location: 'basement ', quantity: 3, product: { productId: prd(1) } }),
    );

    expect(table).toHaveLength(1);
    expect(table[0]?.quantity).toBe(5);
    expect(table[0]?.place).toBe('Basement');
    expect(placesIn(table)).toEqual(['Kitchen Pantry', 'Kitchen Cupboard', 'Basement']);
  });

  it('shows a house place in the house spelling, however the entry spelled it', () => {
    const table = tableFor(addCommand(1, { location: 'kitchen  PANTRY' }));

    expect(table[0]?.place).toBe('Kitchen Pantry');
    expect(table[0]?.entries[0]?.location).toBe('kitchen  PANTRY'); // the entry is unchanged
  });

  it('a row with no eating deadline describes itself with a dated entry before an undated one', () => {
    const sellBy = { ...bestBefore('2027-06-30', 'day'), dateKind: 'sell_by' };
    const [row] = tableFor(
      addCommand(1, { dates: [] }), // first in order, but no date at all
      addCommand(2, { dates: [sellBy] }), // a date, though not an eating deadline
    );

    expect(row?.entries).toHaveLength(2);
    expect(row?.dateRow.stock_id).toBe(stk(2));
  });

  it('prefers an eating deadline to a sell_by date, and the first entry when nothing has a date', () => {
    const sellBy = { ...bestBefore('2020-01-01', 'day'), dateKind: 'sell_by' };
    const withDeadline = tableFor(
      addCommand(1, { dates: [sellBy] }),
      addCommand(2, { dates: [bestBefore('2028-01-01', 'day')] }),
    );
    const undated = tableFor(addCommand(1, { dates: [] }), addCommand(2, { dates: [] }));

    expect(withDeadline[0]?.dateRow.stock_id).toBe(stk(2));
    expect(undated[0]?.dateRow.stock_id).toBe(stk(1));
  });

  it('takes the type from the product and keeps rows in the order they arrived', () => {
    const table = tableFor(
      addCommand(1, {
        product: namedProduct('Beans', { brand: 'Acme', netQuantity: 400, netUnit: 'g' }),
      }),
      addCommand(2, { product: namedProduct('Rice') }),
      setCategoryCommand(3, prd(1), 'Canned beans', 'household_action'),
    );

    expect(table.map((row) => [row.name, row.brand, row.size_label, row.category])).toEqual([
      ['Beans', 'Acme', '400 g', 'Canned beans'],
      ['Rice', '', '', ''],
    ]);
  });
});

// Five rows that differ in every column. Apple and Beans/Attic have dates, Beans/Basement has
// none, and Beans has no type. Cherry and Dates share a quantity.
function sampleTable(): StockTableRow[] {
  return tableFor(
    addCommand(1, {
      product: namedProduct('Apple', { brand: 'Zed' }),
      location: 'Pantry',
      quantity: 1,
      dates: [bestBefore('2027-03', 'month')],
    }),
    addCommand(2, {
      product: namedProduct('Beans', { brand: 'Acme' }),
      location: 'Basement',
      quantity: 5,
    }),
    addCommand(3, {
      product: namedProduct('Cherry', { brand: 'Mid' }),
      location: 'Attic',
      quantity: 3,
      dates: [bestBefore('2026-12-20', 'day')],
    }),
    addCommand(4, {
      product: { productId: prd(2) },
      location: 'Attic',
      quantity: 2,
      dates: [bestBefore('2027-01-05', 'day')],
    }),
    addCommand(5, {
      product: namedProduct('Dates', { brand: 'Dee' }),
      location: 'Pantry',
      quantity: 3,
      dates: [bestBefore('2028-01', 'month')],
    }),
    setCategoryCommand(6, prd(1), 'Snacks', 'household_action'),
    setCategoryCommand(7, prd(3), 'Baking', 'household_action'),
    setCategoryCommand(8, prd(5), 'Drinks', 'derived_estimate'),
  );
}

describe('placesIn and typesIn', () => {
  it('list the house places first in house order, then other places A to Z; types A to Z with "not sorted" last', () => {
    const table = sampleTable();

    expect(placesIn(table)).toEqual([
      'Kitchen Pantry',
      'Kitchen Cupboard',
      'Basement',
      'Attic',
      'Pantry',
    ]);
    expect(typesIn(table)).toEqual(['Baking', 'Drinks', 'Snacks', '']);
  });

  it('leave out "not sorted" when every product has a type', () => {
    const table = tableFor(
      addCommand(1, { product: namedProduct('Beans') }),
      setCategoryCommand(2, prd(1), 'Canned beans', 'household_action'),
    );

    expect(typesIn(table)).toEqual(['Canned beans']);
  });

  it('give one spelling per type, the first met', () => {
    const table = tableFor(
      addCommand(1, { product: namedProduct('Beans') }),
      addCommand(2, { product: namedProduct('Rice') }),
      setCategoryCommand(3, prd(1), 'Soups', 'household_action'),
      setCategoryCommand(4, prd(2), 'soups', 'household_action'),
    );

    expect(typesIn(table)).toEqual(['Soups']);
  });
});

describe('placesIn', () => {
  it('lists the house places even when the table is empty', () => {
    expect(placesIn([])).toEqual(['Kitchen Pantry', 'Kitchen Cupboard', 'Basement']);
  });
});

describe('filterStockTable', () => {
  it('filters by place, by type, and by not sorted; a value matching nothing gives no rows', () => {
    const table = sampleTable();
    const filter = (place: string | null, type: string | null) =>
      ids(filterStockTable(table, { place, type }));

    expect(filter(null, null)).toEqual(ids(table));
    expect(filter('Attic', null)).toEqual(['Beans/Attic', 'Cherry/Attic']);
    expect(filter('  attic', null)).toEqual(['Beans/Attic', 'Cherry/Attic']);
    expect(filter(null, 'Baking')).toEqual(['Cherry/Attic']);
    expect(filter(null, 'baking ')).toEqual(['Cherry/Attic']);
    expect(filter(null, '')).toEqual(['Beans/Attic', 'Beans/Basement']);
    expect(filter('Pantry', 'Snacks')).toEqual(['Apple/Pantry']);
    expect(filter('Garage', null)).toEqual([]);
    expect(filter(null, 'Frozen meals')).toEqual([]);
    expect(filter('Attic', 'Snacks')).toEqual([]);
  });
});

describe('sortStockTable', () => {
  const order = (column: SortColumn, direction: 'asc' | 'desc') =>
    ids(sortStockTable(sampleTable(), { column, direction }));

  it('sorts by product, ties by place', () => {
    expect(order('product', 'asc')).toEqual([
      'Apple/Pantry',
      'Beans/Attic',
      'Beans/Basement',
      'Cherry/Attic',
      'Dates/Pantry',
    ]);
    expect(order('product', 'desc')).toEqual([
      'Dates/Pantry',
      'Cherry/Attic',
      'Beans/Attic',
      'Beans/Basement',
      'Apple/Pantry',
    ]);
  });

  it('sorts by brand, ties by product then place', () => {
    expect(order('brand', 'asc')).toEqual([
      'Beans/Attic', // Acme
      'Beans/Basement', // Acme
      'Dates/Pantry', // Dee
      'Cherry/Attic', // Mid
      'Apple/Pantry', // Zed
    ]);
    expect(order('brand', 'desc')).toEqual([
      'Apple/Pantry',
      'Cherry/Attic',
      'Dates/Pantry',
      'Beans/Attic',
      'Beans/Basement',
    ]);
  });

  it('sorts by place, ties by product', () => {
    expect(order('place', 'asc')).toEqual([
      'Beans/Attic',
      'Cherry/Attic',
      'Beans/Basement',
      'Apple/Pantry',
      'Dates/Pantry',
    ]);
    expect(order('place', 'desc')).toEqual([
      'Apple/Pantry',
      'Dates/Pantry',
      'Beans/Basement',
      'Beans/Attic',
      'Cherry/Attic',
    ]);
  });

  it('sorts by type with the not-sorted rows last both ways', () => {
    expect(order('type', 'asc')).toEqual([
      'Cherry/Attic', // Baking
      'Dates/Pantry', // Drinks
      'Apple/Pantry', // Snacks
      'Beans/Attic', // not sorted
      'Beans/Basement', // not sorted
    ]);
    expect(order('type', 'desc')).toEqual([
      'Apple/Pantry',
      'Dates/Pantry',
      'Cherry/Attic',
      'Beans/Attic',
      'Beans/Basement',
    ]);
  });

  it('sorts by quantity, ties by product', () => {
    expect(order('quantity', 'asc')).toEqual([
      'Apple/Pantry', // 1
      'Beans/Attic', // 2
      'Cherry/Attic', // 3
      'Dates/Pantry', // 3
      'Beans/Basement', // 5
    ]);
    expect(order('quantity', 'desc')).toEqual([
      'Beans/Basement',
      'Cherry/Attic',
      'Dates/Pantry',
      'Beans/Attic',
      'Apple/Pantry',
    ]);
  });

  it('sorts by date with the no-date rows last both ways', () => {
    expect(order('date', 'asc')).toEqual([
      'Cherry/Attic', // 2026-12-20
      'Beans/Attic', // 2027-01-05
      'Apple/Pantry', // 2027-03
      'Dates/Pantry', // 2028-01
      'Beans/Basement', // no date
    ]);
    expect(order('date', 'desc')).toEqual([
      'Dates/Pantry',
      'Apple/Pantry',
      'Beans/Attic',
      'Cherry/Attic',
      'Beans/Basement',
    ]);
  });
});

describe('purity', () => {
  it('neither function changes its input', () => {
    const rows = deepFreeze(
      buildPantryView(
        run(
          addCommand(1, { location: 'Pantry', dates: [bestBefore('2027-06', 'month')] }),
          addCommand(2, { location: 'Cellar', product: { productId: prd(1) } }),
        ),
        TODAY,
      ),
    );
    const table = deepFreeze(buildStockTable(rows));

    expect(() => buildStockTable(rows)).not.toThrow();
    expect(() => sortStockTable(table, { column: 'date', direction: 'desc' })).not.toThrow();
    expect(() => filterStockTable(table, { place: 'Cellar', type: null })).not.toThrow();
    expect(() => placesIn(table)).not.toThrow();
    expect(() => typesIn(table)).not.toThrow();
  });

  it('returns a new array from sort and filter even when nothing changes', () => {
    const table = sampleTable();

    expect(sortStockTable(table, { column: 'product', direction: 'asc' })).not.toBe(table);
    expect(filterStockTable(table, { place: null, type: null })).not.toBe(table);
  });
});
