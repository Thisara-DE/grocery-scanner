import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { StockTableOrder } from '../../domain/stock-table';
import { addCommand, bestBefore, prd, setCategoryCommand, stk } from '../../domain/test-helpers';
import type { SortingStatus } from '../../server/service';
import { stockTableFrom } from '../test-snapshot';
import { StockTable, typeLabel } from './StockTable';

const OFF: SortingStatus = { state: 'off', gaveUp: [] };
const BY_PRODUCT: StockTableOrder = { column: 'product', direction: 'asc' };

const lentils = {
  newProduct: { name: 'Lentils', brand: 'Green Farm', netQuantity: 500, netUnit: 'g' },
};

function renderTable(
  commands: Parameters<typeof stockTableFrom>[0],
  props: { order?: StockTableOrder; sorting?: SortingStatus; onSort?: () => void } = {},
) {
  const onSort = vi.fn();
  render(
    <MemoryRouter>
      <StockTable
        rows={stockTableFrom(commands)}
        order={props.order ?? BY_PRODUCT}
        sorting={props.sorting ?? OFF}
        onSort={props.onSort ?? onSort}
      />
    </MemoryRouter>,
  );
  return { onSort };
}

/** The text of every cell of the body row for `name`. */
function cellsOf(name: string): string[] {
  const row = screen.getAllByRole('row').find((candidate) => within(candidate).queryByText(name));
  if (!row) throw new Error(`no row for ${name}`);
  return within(row)
    .getAllByRole('cell')
    .map((cell) => cell.textContent ?? '');
}

describe('StockTable', () => {
  it('is a real table with the six headings, in order', () => {
    renderTable([addCommand(1)]);

    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader').map((heading) => heading.textContent)).toEqual([
      'Product',
      'Brand and size',
      'Place',
      'Type',
      'Quantity',
      'Earliest date',
    ]);
  });

  it('has one row per product per place, with the total', () => {
    renderTable([
      addCommand(1, { quantity: 2, location: 'Pantry' }),
      addCommand(2, { quantity: 3, location: 'pantry ' }),
      addCommand(3, { quantity: 1, location: 'Basement' }),
      addCommand(4, { product: lentils, quantity: 4, location: 'Pantry' }),
    ]);

    // One header row, then Chickpeas in two places and Lentils in one.
    expect(screen.getAllByRole('row')).toHaveLength(4);
    expect(cellsOf('Lentils')).toEqual([
      'Lentils',
      'Green Farm · 500 g',
      'Pantry',
      'Not sorted',
      '4',
      'Date unknown',
    ]);
    const chickpeasInPantry = screen
      .getAllByRole('row')
      .find((row) => row.textContent?.includes('Chickpeas') && row.textContent.includes('Pantry'));
    expect(within(chickpeasInPantry as HTMLElement).getAllByRole('cell')[4]).toHaveTextContent('5');
  });

  it('has a name, so a screen reader says what the table is', () => {
    renderTable([addCommand(1)]);

    expect(screen.getByRole('table', { name: 'Current stock' })).toBeInTheDocument();
  });

  it('shows the lot of a one-entry row under its name, and nothing when there is no lot', () => {
    renderTable([
      addCommand(1, { manufacturerLot: 'ABC123' }),
      addCommand(2, { product: lentils }),
    ]);

    const chickpeas = screen.getByRole('link', { name: 'Chickpeas' }).closest('td') as HTMLElement;
    const lentilsCell = screen.getByRole('link', { name: 'Lentils' }).closest('td') as HTMLElement;

    expect(chickpeas).toHaveTextContent('Lot ABC123');
    expect(lentilsCell).not.toHaveTextContent('Lot');
  });

  it('labels every cell for the phone layout, which reads the label from data-label', () => {
    renderTable([addCommand(1)]);

    const cells = within(screen.getAllByRole('row')[1] as HTMLElement).getAllByRole('cell');

    expect(cells.map((cell) => cell.getAttribute('data-label'))).toEqual([
      'Product',
      'Brand and size',
      'Place',
      'Type',
      'Quantity',
      'Earliest date',
    ]);
  });

  it('links the product name of a one-entry row to its stock page', () => {
    renderTable([addCommand(1)]);

    expect(screen.getByRole('link', { name: 'Chickpeas' })).toHaveAttribute(
      'href',
      `/stock/${stk(1)}`,
    );
    expect(screen.queryByRole('button', { name: /entries/ })).not.toBeInTheDocument();
  });

  it('gives a several-entry row a button that opens the list of entries, each linking to its page', async () => {
    const user = userEvent.setup();
    renderTable([
      addCommand(1, {
        quantity: 2,
        manufacturerLot: 'ABC123',
        dates: [bestBefore('2027-06', 'month')],
      }),
      addCommand(2, { quantity: 3, dates: [bestBefore('2028-03', 'month')] }),
    ]);
    const toggle = screen.getByRole('button', { name: /Chickpeas/ });

    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();

    await user.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const june = screen.getByRole('link', { name: /Best before Jun 2027/ });
    const march = screen.getByRole('link', { name: /Best before Mar 2028/ });
    expect(june).toHaveAttribute('href', `/stock/${stk(1)}`);
    expect(march).toHaveAttribute('href', `/stock/${stk(2)}`);
    expect(june).toHaveTextContent('Pantry');
    expect(june).toHaveTextContent('Quantity 2');
    expect(june).toHaveTextContent('Lot ABC123');
    expect(march).not.toHaveTextContent('Lot');
    // The button controls the list it opens.
    const list = screen.getByRole('list');
    expect(toggle).toHaveAttribute('aria-controls', list.id);

    await user.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows the label and the badge of the earliest entry in the date cell', () => {
    renderTable([
      addCommand(1, { dates: [bestBefore('2027-06', 'month')] }),
      addCommand(2, { dates: [bestBefore('2026-12-20', 'day')] }),
    ]);

    const dateCell = screen.getAllByRole('cell')[5] as HTMLElement;

    expect(dateCell).toHaveTextContent('Best before 20 Dec 2026');
    expect(within(dateCell).getByText('Within 30 days')).toHaveClass('badge');
  });

  it('marks a passed date with the passed badge', () => {
    renderTable([addCommand(1, { dates: [bestBefore('2026-11', 'month')] })]);

    expect(screen.getByText('Best before passed')).toHaveClass('badge-passed');
  });

  it('shows the type, Sorting… or Not sorted in the type cell', () => {
    const commands = [
      addCommand(1, { product: lentils }),
      addCommand(2, { product: { newProduct: { name: 'Soup' } } }),
      addCommand(3),
      setCategoryCommand(4, prd(1), 'Pasta and grains', 'household_action'),
    ];
    renderTable(commands, { sorting: { state: 'working', gaveUp: [prd(3)] } });

    // typeLabel is the rule; this checks the table uses it for every row.
    expect(cellsOf('Lentils')[3]).toBe('Pasta and grains');
    expect(cellsOf('Soup')[3]).toBe('Sorting…');
    expect(cellsOf('Chickpeas')[3]).toBe('Not sorted');
  });

  it('sorts a column by clicking its heading button, and says which column is sorted', async () => {
    const user = userEvent.setup();
    const { onSort } = renderTable([addCommand(1)], {
      order: { column: 'quantity', direction: 'desc' },
    });

    expect(screen.getByRole('columnheader', { name: 'Quantity' })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
    expect(screen.getByRole('columnheader', { name: 'Product' })).not.toHaveAttribute('aria-sort');

    await user.click(screen.getByRole('button', { name: 'Earliest date' }));

    expect(onSort).toHaveBeenCalledWith('date');
  });

  it('says ascending for an ascending sort', () => {
    renderTable([addCommand(1)], { order: { column: 'place', direction: 'asc' } });

    expect(screen.getByRole('columnheader', { name: 'Place' })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
  });
});

describe('typeLabel', () => {
  it('is the type when there is one, even while sorting', () => {
    expect(typeLabel('Soups', 'prd_1', { state: 'working', gaveUp: [] })).toBe('Soups');
  });

  it('is Sorting… while the sorter is working and has not given up on the product', () => {
    expect(typeLabel('', 'prd_1', { state: 'working', gaveUp: ['prd_2'] })).toBe('Sorting…');
  });

  it('is Not sorted when the sorter is off, paused, or has given up on the product', () => {
    expect(typeLabel('', 'prd_1', { state: 'off', gaveUp: [] })).toBe('Not sorted');
    expect(typeLabel('', 'prd_1', { state: 'paused', gaveUp: [] })).toBe('Not sorted');
    expect(typeLabel('', 'prd_1', { state: 'working', gaveUp: ['prd_1'] })).toBe('Not sorted');
  });
});
