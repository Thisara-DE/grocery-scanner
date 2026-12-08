import { render, screen } from '@testing-library/react';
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
