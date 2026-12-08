import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { jsonResponse, snapshotFrom } from './test-snapshot';
import { PantryProvider } from './usePantry';

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(jsonResponse(snapshotFrom([])))),
  );
});

function renderAt(path: string) {
  return render(
    <PantryProvider>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </PantryProvider>,
  );
}

describe('App routes', () => {
  it('shows the pantry at /', async () => {
    renderAt('/');

    expect(await screen.findByRole('heading', { level: 1, name: 'Pantry' })).toBeInTheDocument();
  });

  it('shows the add-groceries page at /add', async () => {
    renderAt('/add');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Add groceries' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the pantry' })).toHaveAttribute('href', '/');
  });

  it('shows the stock page at /stock/:stockId', async () => {
    renderAt('/stock/stk_missing');

    expect(await screen.findByText('This stock entry was not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the pantry' })).toHaveAttribute('href', '/');
  });

  it('shows "Page not found" with a link home for any other address', () => {
    renderAt('/nowhere');

    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /pantry/i })).toHaveAttribute('href', '/');
  });
});

describe('the demo banner', () => {
  const BANNER = "Demo data. Nothing here is your household's pantry.";

  /** A fake server: /api/health says `demo`, anything else is an empty pantry. */
  function stubServer(health: () => Promise<Response>) {
    const fetchMock = vi.fn((url: RequestInfo | URL) =>
      String(url) === '/api/health' ? health() : Promise.resolve(jsonResponse(snapshotFrom([]))),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('shows on every page when the server says the data is demo data', async () => {
    stubServer(() => Promise.resolve(jsonResponse({ status: 'ok', demo: true })));

    renderAt('/add');

    expect(await screen.findByText(BANNER)).toBeInTheDocument();
  });

  it('is absent for the household pantry', async () => {
    const fetchMock = stubServer(() =>
      Promise.resolve(jsonResponse({ status: 'ok', demo: false })),
    );

    renderAt('/');

    await screen.findByRole('heading', { level: 1, name: 'Pantry' });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/health', expect.anything()));
    expect(screen.queryByText(BANNER)).not.toBeInTheDocument();
  });

  it('is absent, and the app still works, when the health check fails', async () => {
    stubServer(() => Promise.reject(new TypeError('Failed to fetch')));

    renderAt('/');

    expect(await screen.findByRole('heading', { level: 1, name: 'Pantry' })).toBeInTheDocument();
    expect(screen.queryByText(BANNER)).not.toBeInTheDocument();
  });

  it('asks the server only once, however many pages are visited', async () => {
    const fetchMock = stubServer(() => Promise.resolve(jsonResponse({ status: 'ok', demo: true })));

    renderAt('/');
    await screen.findByText(BANNER);
    await screen.findByRole('link', { name: 'Add groceries' });
    await userEvent.setup().click(screen.getByRole('link', { name: 'Add groceries' }));
    await screen.findByRole('heading', { level: 1, name: 'Add groceries' });

    const healthCalls = fetchMock.mock.calls.filter(([url]) => String(url) === '/api/health');
    expect(healthCalls).toHaveLength(1);
    expect(screen.getByText(BANNER)).toBeInTheDocument();
  });
});
