import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { wishlistState } from './bogo/test-bogo';
import { jsonResponse, snapshotFrom } from './test-snapshot';
import { PantryProvider } from './usePantry';

const SESSION = { email: 'ana@example.com', canSignOut: true };

/** A fake server: /api/health and /api/session answer as given, anything else is an empty pantry. */
function stubServer(
  health: () => Promise<Response> = () =>
    Promise.resolve(jsonResponse({ status: 'ok', demo: false, googleSignIn: true, release: null })),
) {
  const fetchMock = vi.fn((url: RequestInfo | URL) => {
    if (String(url) === '/api/health') return health();
    if (String(url) === '/api/session') return Promise.resolve(jsonResponse(SESSION));
    if (String(url) === '/api/bogo')
      return Promise.resolve(jsonResponse({ uploads: 'on', ad: null }));
    if (String(url) === '/api/wishlist') return Promise.resolve(jsonResponse(wishlistState([])));
    return Promise.resolve(jsonResponse(snapshotFrom([])));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  stubServer();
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

  it.each([
    ['/recipes', 'Recipes are not built yet.'],
    ['/bogo', 'No weekly ad yet.'],
  ])("shows the pantry tabs, with this tab's own page, at %s", async (path, copy) => {
    renderAt(path);

    expect(await screen.findByRole('heading', { level: 1, name: 'Pantry' })).toBeInTheDocument();
    expect(await screen.findByText(copy, { exact: false })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Pantry sections' })).toBeInTheDocument();
  });

  it('shows the add-groceries page at /add', async () => {
    renderAt('/add');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Add groceries' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the pantry' })).toHaveAttribute('href', '/');
  });

  it('shows the Use up page at /use', async () => {
    renderAt('/use');

    expect(await screen.findByRole('heading', { level: 1, name: 'Use up' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the pantry' })).toHaveAttribute('href', '/');
  });

  it('shows the date reading trial at /date-trial, and no page links to it', async () => {
    const { unmount } = renderAt('/date-trial');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Date reading trial' }),
    ).toBeInTheDocument();
    unmount();

    // The household opens it by address; a link would send everyone to a trial screen.
    renderAt('/');
    await screen.findByRole('heading', { level: 1, name: 'Pantry' });
    expect(document.querySelector('a[href="/date-trial"]')).toBeNull();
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

describe('the account bar', () => {
  it('shows who is signed in on the pantry page', async () => {
    renderAt('/');

    expect(await screen.findByText('ana@example.com')).toBeInTheDocument();
  });

  it('is absent on the sign-in page, which a signed-out visitor sees', async () => {
    const fetchMock = stubServer();

    renderAt('/signin');

    // The page has loaded once its sign-in link is there; only then is "no bar" a real result.
    await screen.findByRole('link', { name: 'Sign in with Google' });
    expect(screen.queryByText('ana@example.com')).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith('/api/session', expect.anything());
  });
});
