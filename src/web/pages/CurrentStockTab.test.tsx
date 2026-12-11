import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PantrySnapshot, SortingStatus } from '../../server/service';
import { addCommand, bestBefore, prd, setCategoryCommand, stk } from '../../domain/test-helpers';
import { jsonResponse, snapshotFrom } from '../test-snapshot';
import { PantryProvider } from '../usePantry';
import { CurrentStockTab } from './CurrentStockTab';
import { PantryLayout } from './PantryLayout';

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  // The table keeps its filter and order in sessionStorage; one test must not see another's.
  sessionStorage.clear();
});

// A fresh Response for every call: a response body can only be read once.
function serve(snapshot: PantrySnapshot) {
  fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(snapshot)));
}

const lentils = { newProduct: { name: 'Lentils', brand: 'Green Farm' } };
const soup = { newProduct: { name: 'Tomato soup' } };

/** The spec example: chickpeas in two date groups, 2 + 3, plus lentils to search against. */
function chickpeasAndLentils(): PantrySnapshot {
  return snapshotFrom([
    addCommand(1, { quantity: 2, dates: [bestBefore('2027-06', 'month')] }),
    addCommand(2, { quantity: 3, dates: [bestBefore('2028-03', 'month')] }),
    addCommand(3, { product: lentils, quantity: 4, dates: [] }),
  ]);
}

/** Chickpeas and soup in the pantry, lentils in the basement; soup and lentils have a type. */
function threePlacesAndTypes(): PantrySnapshot {
  return snapshotFrom([
    addCommand(1, { quantity: 2, location: 'Pantry' }),
    addCommand(2, { product: lentils, quantity: 4, location: 'Basement' }),
    addCommand(3, { product: soup, quantity: 1, location: 'Pantry' }),
    setCategoryCommand(4, prd(2), 'Pasta and grains', 'household_action'),
    setCategoryCommand(5, prd(3), 'Soups', 'household_action'),
  ]);
}

// The tab lives inside the frame: it reads the search text from the layout's outlet context.
function renderPage() {
  return render(
    <PantryProvider>
      <MemoryRouter>
        <Routes>
          <Route element={<PantryLayout />}>
            <Route index element={<CurrentStockTab />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </PantryProvider>,
  );
}

/** The names in the body rows, top to bottom (a name is a link, or a button for several entries). */
function productOrder(): string[] {
  const table = screen.getByRole('table');
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[0]?.textContent ?? '');
}

describe('CurrentStockTab: products and rows', () => {
  it('shows the chickpeas as one row with 5, and the entries behind a button', async () => {
    const user = userEvent.setup();
    serve(chickpeasAndLentils());
    renderPage();

    const toggle = await screen.findByRole('button', { name: /Chickpeas/ });
    const row = toggle.closest('tr') as HTMLElement;

    expect(screen.getAllByText(/Chickpeas/)).toHaveLength(1);
    expect(within(row).getAllByRole('cell')[4]).toHaveTextContent('5');

    await user.click(toggle);

    expect(within(row).getAllByRole('link')).toHaveLength(2);
  });

  it('links each entry to its stock page', async () => {
    const user = userEvent.setup();
    serve(chickpeasAndLentils());
    renderPage();

    await user.click(await screen.findByRole('button', { name: /Chickpeas/ }));
    const june = screen.getByRole('link', { name: /Best before Jun 2027/ });
    const march = screen.getByRole('link', { name: /Best before Mar 2028/ });

    expect(june).toHaveAttribute('href', `/stock/${stk(1)}`);
    expect(march).toHaveAttribute('href', `/stock/${stk(2)}`);
  });

  it('links a one-entry product by its name, and shows its brand, place and quantity', async () => {
    serve(chickpeasAndLentils());
    renderPage();

    const link = await screen.findByRole('link', { name: 'Lentils' });
    const cells = within(link.closest('tr') as HTMLElement).getAllByRole('cell');

    expect(link).toHaveAttribute('href', `/stock/${stk(3)}`);
    expect(cells[1]).toHaveTextContent('Green Farm');
    expect(cells[2]).toHaveTextContent('Pantry');
    expect(cells[4]).toHaveTextContent('4');
  });

  it('shows the location, quantity and lot of each entry when there is more than one', async () => {
    const user = userEvent.setup();
    serve(
      snapshotFrom([
        addCommand(1, {
          quantity: 2,
          location: 'Garage shelf',
          manufacturerLot: 'ABC123',
          dates: [bestBefore('2027-06', 'month')],
        }),
        addCommand(2, {
          quantity: 1,
          location: 'Garage shelf',
          dates: [bestBefore('2028-03', 'month')],
        }),
      ]),
    );
    renderPage();

    await user.click(await screen.findByRole('button', { name: /Chickpeas/ }));
    const withLot = screen.getByRole('link', { name: /Best before Jun 2027/ });

    expect(withLot).toHaveTextContent('Garage shelf');
    expect(withLot).toHaveTextContent('Quantity 2');
    expect(withLot).toHaveTextContent('Lot ABC123');
    expect(screen.getByRole('link', { name: /Best before Mar 2028/ })).not.toHaveTextContent('Lot');
  });

  it('says Date unknown for a row with no dates', async () => {
    serve(chickpeasAndLentils());
    renderPage();

    const row = (await screen.findByRole('link', { name: 'Lentils' })).closest('tr');

    expect(within(row as HTMLElement).getByText('Date unknown')).toBeInTheDocument();
  });

  it('does not invent a deadline or a badge for a row that has only a sell-by date', async () => {
    const sellBy = { dateKind: 'sell_by', precision: 'day', normalizedDate: '2027-01-05' };
    serve(snapshotFrom([addCommand(1, { dates: [{ ...sellBy, sourceType: 'manual_label' }] })]));
    renderPage();

    await screen.findByRole('link', { name: 'Chickpeas' });

    expect(screen.queryByText('Date unknown')).not.toBeInTheDocument();
    expect(screen.queryByText(/Best before|Use by|Expires/)).not.toBeInTheDocument();
    expect(screen.getByText('No best before or use by date recorded')).toBeInTheDocument();
    expect(document.querySelector('.badge')).toBeNull();
  });

  it('says nothing is in the pantry when it is empty, with no table or filters', async () => {
    serve(snapshotFrom([]));
    renderPage();

    expect(await screen.findByText('Nothing in the pantry yet.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'All places' })).not.toBeInTheDocument();
  });
});

describe('CurrentStockTab: date labels', () => {
  it.each([
    ['best_before', 'day', '2027-06-30', 'Best before 30 Jun 2027'],
    ['best_before', 'month', '2027-06', 'Best before Jun 2027'],
    ['best_before', 'year', '2027', 'Best before 2027'],
    ['use_by', 'day', '2027-06-30', 'Use by 30 Jun 2027'],
    ['expiry', 'month', '2027-06', 'Expires Jun 2027'],
    ['use_by_or_expiry', 'year', '2027', 'Use by / expiry 2027'],
  ])('writes %s at %s precision as "%s"', async (dateKind, precision, normalizedDate, label) => {
    serve(
      snapshotFrom([
        addCommand(1, {
          dates: [{ dateKind, precision, normalizedDate, sourceType: 'manual_label' }],
        }),
      ]),
    );
    renderPage();

    expect(await screen.findByText(label)).toBeInTheDocument();
  });

  it('adds "<Kind> passed" once the date has gone by', async () => {
    serve(snapshotFrom([addCommand(1, { dates: [bestBefore('2026-11', 'month')] })]));
    renderPage();

    expect(await screen.findByText('Best before Nov 2026')).toBeInTheDocument();
    expect(screen.getByText('Best before passed')).toBeInTheDocument();
  });

  it('adds "Within 30 days" for a date coming up soon', async () => {
    serve(snapshotFrom([addCommand(1, { dates: [bestBefore('2026-12-20', 'day')] })]));
    renderPage();

    expect(await screen.findByText('Best before 20 Dec 2026')).toBeInTheDocument();
    expect(screen.getByText('Within 30 days')).toBeInTheDocument();
  });

  it('adds no badge for a date far away, and never says safe or spoiled', async () => {
    serve(chickpeasAndLentils());
    renderPage();

    await screen.findByText('Best before Jun 2027');

    expect(screen.queryByText(/passed|Within 30 days/)).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/safe|spoil|expired food/i);
  });
});

describe('CurrentStockTab: type column', () => {
  it('shows the type, Sorting… while the sorter works, and Not sorted once it has given up', async () => {
    serve(
      snapshotFrom(
        [
          addCommand(1),
          addCommand(2, { product: lentils }),
          addCommand(3, { product: soup }),
          setCategoryCommand(4, prd(3), 'Soups', 'household_action'),
        ],
        '2026-12-08',
        { state: 'working', gaveUp: [prd(2)] },
      ),
    );
    renderPage();

    const typeOf = async (name: string) => {
      const row = (await screen.findByRole('link', { name })).closest('tr') as HTMLElement;
      return within(row).getAllByRole('cell')[3];
    };

    expect(await typeOf('Tomato soup')).toHaveTextContent('Soups');
    expect(await typeOf('Chickpeas')).toHaveTextContent('Sorting…');
    expect(await typeOf('Lentils')).toHaveTextContent('Not sorted');
  });
});

describe('CurrentStockTab: search, place and type', () => {
  it('combine: each narrows the same table', async () => {
    const user = userEvent.setup();
    serve(
      snapshotFrom([
        addCommand(1, { location: 'Pantry' }),
        addCommand(2, { product: lentils, location: 'Basement' }),
        addCommand(3, { product: soup, location: 'Pantry' }),
        addCommand(4, { product: { newProduct: { name: 'Tomato paste' } }, location: 'Basement' }),
        setCategoryCommand(5, prd(3), 'Soups', 'household_action'),
        setCategoryCommand(6, prd(4), 'Soups', 'household_action'),
      ]),
    );
    renderPage();
    await screen.findByRole('table');
    expect(productOrder()).toEqual(['Chickpeas', 'Lentils', 'Tomato paste', 'Tomato soup']);

    await user.click(screen.getByRole('button', { name: 'Pantry' }));
    expect(productOrder()).toEqual(['Chickpeas', 'Tomato soup']);

    await user.click(screen.getByRole('button', { name: 'Soups' }));
    expect(productOrder()).toEqual(['Tomato soup']);

    await user.click(screen.getByRole('button', { name: 'All places' }));
    expect(productOrder()).toEqual(['Tomato paste', 'Tomato soup']);

    await user.type(screen.getByLabelText('Search pantry'), 'paste');
    expect(productOrder()).toEqual(['Tomato paste']);

    await user.click(screen.getByRole('button', { name: 'Pantry' }));
    expect(screen.getByText(/Nothing matches/)).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('always lists All places and the three house places, then older places; an old spelling counts as its house place', async () => {
    const user = userEvent.setup();
    serve(
      snapshotFrom([
        addCommand(1, { location: 'kitchen pantry' }),
        addCommand(2, { product: lentils, location: 'Garage shelf' }),
      ]),
    );
    renderPage();
    await screen.findByRole('table');

    const places = within(screen.getByRole('group', { name: 'Place' })).getAllByRole('button');
    expect(places.map((button) => button.textContent)).toEqual([
      'All places',
      'Kitchen Pantry',
      'Kitchen Cupboard',
      'Basement',
      'Garage shelf',
    ]);

    await user.click(screen.getByRole('button', { name: 'Kitchen Pantry' }));
    expect(productOrder()).toEqual(['Chickpeas']);

    await user.click(screen.getByRole('button', { name: 'Basement' }));
    expect(screen.getByText('Nothing matches the chosen place and type.')).toBeInTheDocument();
  });

  it('keeps the place and type buttons when the search leaves nothing, so they can be changed', async () => {
    const user = userEvent.setup();
    serve(threePlacesAndTypes());
    renderPage();
    await screen.findByRole('table');

    await user.type(screen.getByLabelText('Search pantry'), 'zzz');

    expect(screen.getByText('Nothing matches “zzz”.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All places' })).toBeInTheDocument();
  });

  it('says so when a place and a type have no product in common, without a search', async () => {
    const user = userEvent.setup();
    serve(threePlacesAndTypes());
    renderPage();
    await screen.findByRole('table');

    await user.click(screen.getByRole('button', { name: 'Basement' }));
    await user.click(screen.getByRole('button', { name: 'Soups' }));

    expect(screen.getByText('Nothing matches the chosen place and type.')).toBeInTheDocument();
  });

  it('does not shrink the filter buttons to what the search found', async () => {
    const user = userEvent.setup();
    serve(threePlacesAndTypes());
    renderPage();
    await screen.findByRole('table');

    await user.type(screen.getByLabelText('Search pantry'), 'lentils');

    expect(productOrder()).toEqual(['Lentils']);
    expect(screen.getByRole('button', { name: 'Pantry' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Soups' })).toBeInTheDocument();
  });

  it('counts the whole row in the total even when the search matches one entry', async () => {
    const user = userEvent.setup();
    serve(
      snapshotFrom([
        addCommand(1, { quantity: 2, manufacturerLot: 'LOT-A' }),
        addCommand(2, { quantity: 3, manufacturerLot: 'LOT-B' }),
      ]),
    );
    renderPage();
    await screen.findByRole('table');

    await user.type(screen.getByLabelText('Search pantry'), 'LOT-A');

    const row = screen.getAllByRole('row')[1] as HTMLElement;
    expect(within(row).getAllByRole('cell')[4]).toHaveTextContent('5');
  });

  it('offers Not sorted yet while a product has no type, and filters to those', async () => {
    const user = userEvent.setup();
    serve(
      snapshotFrom([
        addCommand(1),
        addCommand(2, { product: soup }),
        setCategoryCommand(3, prd(2), 'Soups', 'household_action'),
      ]),
    );
    renderPage();
    await screen.findByRole('table');

    await user.click(screen.getByRole('button', { name: 'Not sorted yet' }));

    expect(productOrder()).toEqual(['Chickpeas']);
  });
});

describe('CurrentStockTab: sorting', () => {
  it('starts by product A to Z, and a heading click re-sorts, and again reverses', async () => {
    const user = userEvent.setup();
    serve(
      snapshotFrom([
        addCommand(1, { quantity: 2 }),
        addCommand(2, { product: lentils, quantity: 9 }),
        addCommand(3, { product: soup, quantity: 5 }),
      ]),
    );
    renderPage();
    await screen.findByRole('table');
    expect(productOrder()).toEqual(['Chickpeas', 'Lentils', 'Tomato soup']);
    expect(screen.getByRole('columnheader', { name: 'Product' })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );

    await user.click(screen.getByRole('button', { name: 'Quantity' }));
    expect(productOrder()).toEqual(['Chickpeas', 'Tomato soup', 'Lentils']);
    expect(screen.getByRole('columnheader', { name: 'Quantity' })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
    expect(screen.getByRole('columnheader', { name: 'Product' })).not.toHaveAttribute('aria-sort');

    await user.click(screen.getByRole('button', { name: 'Quantity' }));
    expect(productOrder()).toEqual(['Lentils', 'Tomato soup', 'Chickpeas']);
    expect(screen.getByRole('columnheader', { name: 'Quantity' })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
  });

  it('puts a row with only a sell-by date last when sorting by date', async () => {
    const user = userEvent.setup();
    const sellBy = { dateKind: 'sell_by', precision: 'day', normalizedDate: '2027-01-05' };
    serve(
      snapshotFrom([
        addCommand(1, { dates: [{ ...sellBy, sourceType: 'manual_label' }] }),
        addCommand(2, { product: lentils, dates: [bestBefore('2028-03', 'month')] }),
        addCommand(3, { product: soup, dates: [bestBefore('2027-06', 'month')] }),
      ]),
    );
    renderPage();
    await screen.findByRole('table');

    await user.click(screen.getByRole('button', { name: 'Earliest date' }));

    expect(productOrder()).toEqual(['Tomato soup', 'Lentils', 'Chickpeas']);
  });

  it('keeps the choice when the page is shown again (a new mount in the same session)', async () => {
    const user = userEvent.setup();
    serve(threePlacesAndTypes());
    const first = renderPage();
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Basement' }));
    await user.click(screen.getByRole('button', { name: 'Quantity' }));
    first.unmount();

    renderPage();
    await screen.findByRole('table');

    expect(productOrder()).toEqual(['Lentils']);
    expect(screen.getByRole('button', { name: 'Basement' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('columnheader', { name: 'Quantity' })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
  });

  it('shows everything when the kept place is no longer in the pantry, and forgets it', async () => {
    sessionStorage.setItem(
      'pantry.stockTable.v1',
      JSON.stringify({ place: 'Garage', type: 'Drinks', column: 'product', direction: 'asc' }),
    );
    serve(threePlacesAndTypes());
    renderPage();
    await screen.findByRole('table');

    expect(productOrder()).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'All places' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'All types' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // Forgotten, so the place coming back later does not switch the filter on by surprise.
    await vi.waitFor(() => {
      const kept = JSON.parse(sessionStorage.getItem('pantry.stockTable.v1') ?? '{}') as {
        place: string | null;
        type: string | null;
      };
      expect(kept.place).toBeNull();
      expect(kept.type).toBeNull();
    });
  });
});

describe('CurrentStockTab: sorting notices and quiet reloads', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const unsorted = (sorting: SortingStatus) => snapshotFrom([addCommand(1)], '2026-12-08', sorting);

  const PAUSED_NOTICE =
    'Sorting into types is not working at the moment. Everything else works as usual.';

  it('the paused notice appears only when paused', async () => {
    serve(unsorted({ state: 'paused', gaveUp: [] }));
    const paused = renderPage();
    expect(await screen.findByText(PAUSED_NOTICE)).toHaveAttribute('role', 'status');
    paused.unmount();

    for (const state of ['working', 'off'] as const) {
      serve(unsorted({ state, gaveUp: [] }));
      const view = renderPage();
      await screen.findByRole('table');
      expect(screen.queryByText(PAUSED_NOTICE)).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it('puts the paused notice above the filters', async () => {
    serve(unsorted({ state: 'paused', gaveUp: [] }));
    renderPage();

    const notice = await screen.findByText(PAUSED_NOTICE);
    const filters = await screen.findByRole('button', { name: 'All places' });

    expect(notice.compareDocumentPosition(filters) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // Review focus 5: the sign-in ends, or the network drops, while the page reloads for Sorting….
  it.each([
    ['a 401', () => Promise.resolve(jsonResponse({ error: { code: 'not_signed_in' } }, 401))],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])(
    'a failed reload (%s) stops the quiet reloads and leaves the table on screen',
    async (_name, failure) => {
      vi.useFakeTimers();
      fetchMock.mockImplementationOnce(() =>
        Promise.resolve(jsonResponse(unsorted({ state: 'working', gaveUp: [] }))),
      );
      fetchMock.mockImplementation(failure);
      renderPage();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByRole('table')).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_000);
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('alert')).toBeInTheDocument(); // the banner that already exists

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * 60_000);
      });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('link', { name: 'Chickpeas' })).toBeInTheDocument();
      expect(screen.getAllByRole('alert')).toHaveLength(1);
    },
  );
});
