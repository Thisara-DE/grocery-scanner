import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../api';
import { SignInPage } from './SignInPage';

vi.mock('../api', () => ({ getHealth: vi.fn() }));

const getHealth = vi.mocked(api.getHealth);

beforeEach(() => {
  getHealth
    .mockReset()
    .mockResolvedValue({ status: 'ok', demo: false, googleSignIn: true, release: null });
});

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <SignInPage />
    </MemoryRouter>,
  );
}

describe('SignInPage', () => {
  it('shows the heading, a sentence and a plain link to Google sign-in', async () => {
    renderAt('/signin');

    expect(screen.getByRole('heading', { level: 1, name: 'Pantry' })).toBeInTheDocument();
    expect(screen.getByText('Sign in to see the household pantry.')).toBeInTheDocument();
    // A plain link, so the browser loads the page from the server instead of the router.
    expect(await screen.findByRole('link', { name: 'Sign in with Google' })).toHaveAttribute(
      'href',
      '/auth/google',
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    ['not_in_household', 'This Google account is not part of the household. Try another account.'],
    ['signin_failed', 'Sign-in did not finish. Try again.'],
  ])('shows the sentence for ?error=%s as an alert', async (code, sentence) => {
    renderAt(`/signin?error=${code}`);

    expect(await screen.findByRole('alert')).toHaveTextContent(sentence);
  });

  it('treats an unknown error as data: no alert and none of its text', async () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const { container } = renderAt(`/signin?error=${encodeURIComponent(hostile)}`);

    await screen.findByRole('link', { name: 'Sign in with Google' });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(container).not.toHaveTextContent('onerror');
    expect(container.querySelector('img')).toBeNull();
  });

  it('says sign-in is not set up, with no link, when the server has no Google sign-in', async () => {
    getHealth.mockResolvedValue({ status: 'ok', demo: false, googleSignIn: false, release: null });

    renderAt('/signin');

    expect(await screen.findByText('Sign-in is not set up on this server.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Sign in with Google' })).not.toBeInTheDocument();
  });
});
