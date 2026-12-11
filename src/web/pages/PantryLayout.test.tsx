import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PantrySnapshot } from '../../server/service';
import { addCommand, bestBefore } from '../../domain/test-helpers';
import { messageFor } from '../messages';
import { jsonResponse, snapshotFrom } from '../test-snapshot';
import { PantryProvider, usePantry } from '../usePantry';
import { CurrentStockTab } from './CurrentStockTab';
import { NotBuiltTab } from './NotBuiltTab';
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

// The same nested routes App uses for the pantry page, without the account bar and banners
// (which ask the server things these tests do not fake).
function renderAt(path = '/', extra?: React.ReactNode) {
  return render(
    <PantryProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<PantryLayout />}>
            <Route index element={<CurrentStockTab />} />
            <Route path="recipes" element={<NotBuiltTab message="Recipes are not built yet." />} />
            <Route path="bogo" element={<NotBuiltTab message="Publix BOGO is not built yet." />} />
          </Route>
        </Routes>
        {extra}
      </MemoryRouter>
    </PantryProvider>,
  );
}

/** A way for a test to call refresh() and apply(), which the page itself never calls directly. */
function Controls({ next }: { next: PantrySnapshot }) {
  const { refresh, apply } = usePantry();
  return (
    <>
      <button onClick={() => void refresh()}>Reload</button>
      <button onClick={() => apply(next)}>Apply</button>
    </>
  );
}

describe('PantryLayout: tabs', () => {
  it('draws the three tabs after the Refresh button, in order', async () => {
    serve(chickpeasAndLentils());
    renderAt();

    const refresh = await screen.findByRole('button', { name: 'Refresh' });
    const tabs = within(screen.getByRole('navigation', { name: 'Pantry sections' })).getAllByRole(
      'link',
    );

    expect(tabs.map((tab) => tab.textContent)).toEqual(['Current stock', 'Recipes', 'Publix BOGO']);
    expect(tabs.map((tab) => tab.getAttribute('href'))).toEqual(['/', '/recipes', '/bogo']);
    for (const tab of tabs) {
      expect(refresh.compareDocumentPosition(tab) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('marks Current stock as the current tab at /', async () => {
    serve(chickpeasAndLentils());
    renderAt('/');

    expect(await screen.findByRole('link', { name: 'Current stock' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('link', { name: 'Recipes' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link', { name: 'Publix BOGO' })).not.toHaveAttribute('aria-current');
  });

  it('says Recipes are not built yet at /recipes, and keeps the tabs', async () => {
    serve(chickpeasAndLentils());
    renderAt('/recipes');

    expect(await screen.findByText('Recipes are not built yet.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Recipes' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Current stock' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Chickpeas/ })).not.toBeInTheDocument();
  });

  it('says Publix BOGO is not built yet at /bogo', async () => {
    serve(chickpeasAndLentils());
    renderAt('/bogo');

    expect(await screen.findByText('Publix BOGO is not built yet.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Publix BOGO' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('switches tabs without loading the pantry again', async () => {
    const user = userEvent.setup();
    serve(chickpeasAndLentils());
    renderAt('/');
    await screen.findByRole('button', { name: /Chickpeas/ });

    await user.click(screen.getByRole('link', { name: 'Recipes' }));
    expect(screen.getByText('Recipes are not built yet.')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Current stock' }));

    expect(await screen.findByRole('button', { name: /Chickpeas/ })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('PantryLayout: search', () => {
  it('the search box still narrows the stock list: "chick" keeps the chickpeas, "beans" hides them', async () => {
    const user = userEvent.setup();
    serve(chickpeasAndLentils());
    renderAt();
    await screen.findByRole('button', { name: /Chickpeas/ });
    const search = screen.getByLabelText('Search pantry');

    await user.type(search, 'chick');
    expect(screen.getByRole('button', { name: /Chickpeas/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Lentils' })).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, 'beans');
    expect(screen.queryByRole('button', { name: /Chickpeas/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Nothing matches/)).toBeInTheDocument();
  });

  it('has a visible label, and the page has just its one heading', async () => {
    serve(chickpeasAndLentils());
    renderAt();
    await screen.findByRole('button', { name: /Chickpeas/ });

    expect(screen.getByText('Search pantry')).toBeVisible();
    expect(screen.getByRole('searchbox', { name: 'Search pantry' })).toBeInTheDocument();
    const levels = screen.getAllByRole('heading').map((heading) => heading.tagName);
    expect(levels).toEqual(['H1']);
  });

  it('wraps the page in .pantry-page, which the CSS widens for the table', async () => {
    serve(chickpeasAndLentils());
    const { container } = renderAt();
    await screen.findByRole('button', { name: /Chickpeas/ });

    expect(container.querySelector('.pantry-page')).not.toBeNull();
  });

  it('links to the add page from the header', async () => {
    serve(chickpeasAndLentils());
    renderAt();

    expect(await screen.findByRole('link', { name: 'Add groceries' })).toHaveAttribute(
      'href',
      '/add',
    );
  });
});

describe('PantryLayout: loading and failing', () => {
  it('says it is loading until the pantry arrives', async () => {
    serve(chickpeasAndLentils());
    renderAt();

    expect(screen.getByText('Loading the pantry…')).toBeInTheDocument();
    await screen.findByRole('button', { name: /Chickpeas/ });
    expect(screen.queryByText('Loading the pantry…')).not.toBeInTheDocument();
  });

  it('shows a banner with Retry when the first load fails, and recovers on Retry', async () => {
    const user = userEvent.setup();
    serve(chickpeasAndLentils());
    // A "once" result goes first, so only the first request fails and Retry gets the pantry.
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    renderAt();

    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent(messageFor('network_error'));
    expect(screen.queryByRole('button', { name: /Chickpeas/ })).not.toBeInTheDocument();

    await user.click(within(banner).getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('button', { name: /Chickpeas/ })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows our own sentence, never the server message, for an API error', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        jsonResponse(
          { error: { code: 'not_signed_in', message: '<img src=x onerror=alert(1)>' } },
          401,
        ),
      ),
    );
    renderAt();

    const banner = await screen.findByRole('alert');

    expect(banner).toHaveTextContent(messageFor('not_signed_in'));
    expect(banner).not.toHaveTextContent('onerror');
  });

  it('keeps the last pantry on screen when a refresh fails', async () => {
    const user = userEvent.setup();
    serve(chickpeasAndLentils());
    renderAt('/', <Controls next={snapshotFrom([])} />);
    await screen.findByRole('button', { name: /Chickpeas/ });

    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await user.click(screen.getByRole('button', { name: 'Reload' }));

    const banner = await screen.findByRole('alert');
    expect(within(banner).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Chickpeas/ })).toBeInTheDocument();

    await user.click(within(banner).getByRole('button', { name: 'Retry' }));
    await vi.waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /Chickpeas/ })).toBeInTheDocument();
  });
});

describe('PantryLayout: freshness line', () => {
  it('shows when the pantry was loaded, in 24-hour local time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 14, 5));
    serve(chickpeasAndLentils());
    renderAt();

    expect(await screen.findByText('Updated 14:05')).toBeInTheDocument();
  });

  it('writes the hour after midnight as 00, not 24', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 0, 7));
    serve(chickpeasAndLentils());
    renderAt();

    expect(await screen.findByText('Updated 00:07')).toBeInTheDocument();
  });

  it('has a Refresh button next to it that loads the pantry again', async () => {
    const user = userEvent.setup();
    serve(chickpeasAndLentils());
    renderAt();
    await screen.findByText(/^Updated /);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    serve(snapshotFrom([addCommand(9, { product: lentils })]));
    await user.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByRole('link', { name: 'Lentils' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Chickpeas/ })).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shows the new pantry and the new time after apply()', async () => {
    const user = userEvent.setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 14, 5));
    serve(chickpeasAndLentils());
    renderAt('/', <Controls next={snapshotFrom([addCommand(9, { product: lentils })])} />);
    await screen.findByText('Updated 14:05');

    vi.setSystemTime(new Date(2026, 11, 8, 15, 30));
    await user.click(screen.getByRole('button', { name: 'Apply' }));

    expect(screen.getByText('Updated 15:30')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Chickpeas/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Lentils' })).toBeInTheDocument();
  });
});
