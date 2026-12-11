import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PantrySnapshot } from '../../server/service';
import { addCommand, bestBefore, stk } from '../../domain/test-helpers';
import { jsonResponse, snapshotFrom } from '../test-snapshot';
import { PantryProvider } from '../usePantry';
import { CurrentStockTab } from './CurrentStockTab';
import { PantryLayout } from './PantryLayout';

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

// A fresh Response for every call: a response body can only be read once.
function serve(snapshot: PantrySnapshot) {
  fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(snapshot)));
}

const lentils = { newProduct: { name: 'Lentils', brand: 'Green Farm' } };

/** The spec example: chickpeas in two date groups, 2 + 3, plus lentils to search against. */
function chickpeasAndLentils(): PantrySnapshot {
  return snapshotFrom([
    addCommand(1, { quantity: 2, dates: [bestBefore('2027-06', 'month')] }),
    addCommand(2, { quantity: 3, dates: [bestBefore('2028-03', 'month')] }),
    addCommand(3, { product: lentils, quantity: 4, dates: [] }),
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

describe('CurrentStockTab: products and rows', () => {
  it('shows the chickpeas as one product with two rows and 5 in stock', async () => {
    serve(chickpeasAndLentils());
    renderPage();

    const heading = await screen.findByRole('heading', { level: 2, name: 'Chickpeas' });
    const product = heading.closest('section');
    expect(product).not.toBeNull();
    const card = within(product as HTMLElement);

    expect(screen.getAllByRole('heading', { name: 'Chickpeas' })).toHaveLength(1);
    expect(card.getByText('5 in stock')).toBeInTheDocument();
    expect(card.getByText('2 date groups')).toBeInTheDocument();
    expect(card.getAllByRole('link')).toHaveLength(2);
  });

  it('links each row to its stock page', async () => {
    serve(chickpeasAndLentils());
    renderPage();

    const june = await screen.findByRole('link', { name: /Best before Jun 2027/ });
    const march = screen.getByRole('link', { name: /Best before Mar 2028/ });

    expect(june).toHaveAttribute('href', `/stock/${stk(1)}`);
    expect(march).toHaveAttribute('href', `/stock/${stk(2)}`);
  });

  it('shows location, quantity and the lot when there is one', async () => {
    serve(
      snapshotFrom([
        addCommand(1, {
          quantity: 2,
          location: 'Garage shelf',
          manufacturerLot: 'ABC123',
          dates: [bestBefore('2027-06', 'month')],
        }),
        addCommand(2, { quantity: 1, location: 'Pantry', dates: [bestBefore('2028-03', 'month')] }),
      ]),
    );
    renderPage();

    const withLot = await screen.findByRole('link', { name: /Garage shelf/ });
    expect(within(withLot).getByText('Quantity 2')).toBeInTheDocument();
    expect(within(withLot).getByText('Lot ABC123')).toBeInTheDocument();

    const withoutLot = screen.getByRole('link', { name: /Pantry/ });
    expect(within(withoutLot).queryByText(/Lot/)).not.toBeInTheDocument();
  });

  it('shows a product with one row without a date-group count', async () => {
    serve(chickpeasAndLentils());
    renderPage();

    const lentils = (await screen.findByRole('heading', { name: 'Lentils' })).closest('section');
    const card = within(lentils as HTMLElement);

    expect(card.getByText('4 in stock')).toBeInTheDocument();
    expect(card.queryByText(/date group/)).not.toBeInTheDocument();
    expect(card.getByText('Green Farm')).toBeInTheDocument();
  });

  it('says Date unknown for a row with no dates', async () => {
    serve(chickpeasAndLentils());
    renderPage();

    const lentils = (await screen.findByRole('heading', { name: 'Lentils' })).closest('section');

    expect(within(lentils as HTMLElement).getByText('Date unknown')).toBeInTheDocument();
  });

  it('does not invent a deadline for a row that has only a sell-by date', async () => {
    const sellBy = { dateKind: 'sell_by', precision: 'day', normalizedDate: '2027-01-05' };
    serve(snapshotFrom([addCommand(1, { dates: [{ ...sellBy, sourceType: 'manual_label' }] })]));
    renderPage();

    await screen.findByRole('heading', { name: 'Chickpeas' });

    expect(screen.queryByText('Date unknown')).not.toBeInTheDocument();
    expect(screen.queryByText(/Best before|Use by|Expires/)).not.toBeInTheDocument();
    expect(screen.getByText('No best before or use by date recorded')).toBeInTheDocument();
  });

  it('says nothing is in the pantry when it is empty', async () => {
    serve(snapshotFrom([]));
    renderPage();

    expect(await screen.findByText('Nothing in the pantry yet.')).toBeInTheDocument();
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
