import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PantrySnapshot } from '../../server/service';
import { addCommand, bestBefore } from '../../domain/test-helpers';
import { messageFor } from '../messages';
import { jsonResponse, snapshotFrom } from '../test-snapshot';
import { PantryProvider, usePantry } from '../usePantry';
import { CurrentStockTab } from './CurrentStockTab';
import { NotBuiltTab } from './NotBuiltTab';
import { HOLDS_TAB } from '../tabSwipe';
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
            <Route path="bogo" element={<p>The weekly ad page.</p>} />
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

  it('marks Publix BOGO as the current tab at /bogo, and draws that tab', async () => {
    serve(chickpeasAndLentils());
    renderAt('/bogo');

    expect(await screen.findByText('The weekly ad page.')).toBeInTheDocument();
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

  it('links to the Use up page from the header', async () => {
    serve(chickpeasAndLentils());
    renderAt();

    expect(await screen.findByRole('link', { name: 'Use up' })).toHaveAttribute('href', '/use');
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

/** Where the tab bar's top edge sits in these tests (jsdom has no layout of its own). */
const TAB_BAR_TOP = 200;

/**
 * A one-finger swipe on `element` from x `fromX` to x `toX`, at height `y` (below the tab bar
 * unless given).
 */
function swipe(element: Element, fromX: number, toX: number, { y = 300, fingers = 1 } = {}) {
  const start = { clientX: fromX, clientY: y };
  fireEvent.touchStart(element, {
    touches: Array.from({ length: fingers }, () => start),
    changedTouches: [start],
  });
  fireEvent.touchEnd(element, { touches: [], changedTouches: [{ clientX: toX, clientY: y + 5 }] });
}

function tabBar(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Pantry sections' });
}

function currentTab(): string | null {
  return tabBar().querySelector('[aria-current="page"]')?.textContent ?? null;
}

describe('PantryLayout: swiping between tabs', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const top = this.matches('nav.tabs') ? TAB_BAR_TOP : 0;
      return new DOMRect(0, top, 0, 0);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('goes to the next tab on a swipe left on empty space below a short tab', async () => {
    serve(chickpeasAndLentils());
    renderAt('/recipes');
    await screen.findByText('Recipes are not built yet.');

    swipe(document.body, 600, 400, { y: 700 });

    expect(await screen.findByText('The weekly ad page.')).toBeInTheDocument();
  });

  it('goes to the next tab on a swipe left over the tab page', async () => {
    serve(chickpeasAndLentils());
    renderAt('/');
    const lentils = await screen.findByRole('link', { name: 'Lentils' });

    swipe(lentils, 600, 400);

    expect(await screen.findByText('Recipes are not built yet.')).toBeInTheDocument();
    expect(currentTab()).toBe('Recipes');
  });

  it('goes to the previous tab on a swipe right over the tab bar', async () => {
    serve(chickpeasAndLentils());
    renderAt('/bogo');
    await screen.findByText('The weekly ad page.');

    swipe(tabBar(), 400, 600);

    expect(await screen.findByText('Recipes are not built yet.')).toBeInTheDocument();
  });

  it('stops at the ends', async () => {
    serve(chickpeasAndLentils());
    renderAt('/bogo');
    await screen.findByText('The weekly ad page.');

    swipe(screen.getByText('The weekly ad page.'), 600, 400);
    expect(currentTab()).toBe('Publix BOGO');
  });

  it('stops at the first tab too', async () => {
    serve(chickpeasAndLentils());
    renderAt('/');
    const lentils = await screen.findByRole('link', { name: 'Lentils' });

    swipe(lentils, 400, 600);
    expect(currentTab()).toBe('Current stock');
  });

  it('ignores a swipe that starts above the tab bar (header, search box, Refresh)', async () => {
    serve(chickpeasAndLentils());
    renderAt('/');
    await screen.findByRole('link', { name: 'Lentils' });

    swipe(screen.getByRole('button', { name: 'Refresh' }), 600, 400, { y: TAB_BAR_TOP - 1 });
    swipe(screen.getByRole('heading', { name: 'Pantry' }), 600, 400, { y: 20 });
    expect(currentTab()).toBe('Current stock');

    swipe(tabBar(), 600, 400, { y: TAB_BAR_TOP });
    expect(await screen.findByText('Recipes are not built yet.')).toBeInTheDocument();
  });

  it('ignores a swipe in a text box', async () => {
    serve(chickpeasAndLentils());
    renderAt('/');
    await screen.findByRole('link', { name: 'Lentils' });

    // Even if the box were below the bar, a drag there moves the text cursor.
    swipe(screen.getByRole('searchbox', { name: 'Search pantry' }), 600, 400);
    expect(currentTab()).toBe('Current stock');
  });

  it('does nothing while something on the page holds the tab (an ad upload under way)', async () => {
    serve(chickpeasAndLentils());
    renderAt('/bogo', <div {...HOLDS_TAB}>Reading page 4 of 12</div>);
    await screen.findByText('The weekly ad page.');

    swipe(screen.getByText('Reading page 4 of 12'), 400, 600);
    swipe(tabBar(), 400, 600);
    swipe(document.body, 400, 600, { y: 700 });

    expect(currentTab()).toBe('Publix BOGO');
    expect(screen.getByText('The weekly ad page.')).toBeInTheDocument();
  });

  it('ignores a two-finger swipe (a pinch)', async () => {
    serve(chickpeasAndLentils());
    renderAt('/');
    const lentils = await screen.findByRole('link', { name: 'Lentils' });

    swipe(lentils, 600, 400, { fingers: 2 });
    expect(currentTab()).toBe('Current stock');
  });

  it('keeps the search text when a swipe changes tab', async () => {
    const user = userEvent.setup();
    serve(chickpeasAndLentils());
    renderAt('/');
    await screen.findByRole('link', { name: 'Lentils' });
    await user.type(screen.getByRole('searchbox', { name: 'Search pantry' }), 'len');

    swipe(tabBar(), 600, 400);

    expect(await screen.findByText('Recipes are not built yet.')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search pantry' })).toHaveValue('len');
  });
});

describe('PantryLayout: freshness line', () => {
  it('puts the Refresh button before the Updated time', async () => {
    serve(chickpeasAndLentils());
    renderAt();

    const updated = await screen.findByText(/^Updated /);
    const refresh = screen.getByRole('button', { name: 'Refresh' });
    expect(
      refresh.compareDocumentPosition(updated) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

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
