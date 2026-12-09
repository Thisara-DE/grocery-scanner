import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../api';
import { AccountBar } from './AccountBar';

// Keep the real ApiError, replace only the two calls that would use the network.
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  getSession: vi.fn(),
  signOut: vi.fn(),
}));

const getSession = vi.mocked(api.getSession);
const signOut = vi.mocked(api.signOut);

beforeEach(() => {
  getSession.mockReset().mockResolvedValue({ email: 'ana@example.com', canSignOut: true });
  signOut.mockReset().mockResolvedValue(true);
});

describe('AccountBar', () => {
  it('shows the email and a Sign out button when the session can sign out', async () => {
    render(<AccountBar />);

    expect(await screen.findByText('ana@example.com')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('shows the email but no button when the session cannot sign out', async () => {
    getSession.mockResolvedValue({ email: 'dev@example.com', canSignOut: false });

    render(<AccountBar />);

    expect(await screen.findByText('dev@example.com')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
  });

  it('renders nothing when the session cannot be read', async () => {
    getSession.mockRejectedValue(new api.ApiError('not_signed_in', 'no'));

    const { container } = render(<AccountBar />);

    // Let the rejected promise settle before checking that nothing appeared.
    await vi.waitFor(() => expect(getSession).toHaveBeenCalled());
    await Promise.resolve();
    expect(container).toBeEmptyDOMElement();
  });

  it('stays on the page and says so when the sign-out did not work', async () => {
    signOut.mockResolvedValue(false);
    const onSignedOut = vi.fn();
    render(<AccountBar onSignedOut={onSignedOut} />);

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Sign out' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not sign out. Check your connection and try again.',
    );
    expect(onSignedOut).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('clears the message when the next try works', async () => {
    signOut.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const onSignedOut = vi.fn();
    render(<AccountBar onSignedOut={onSignedOut} />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(onSignedOut).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('signs out, then calls onSignedOut', async () => {
    const onSignedOut = vi.fn();
    render(<AccountBar onSignedOut={onSignedOut} />);

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Sign out' }));

    expect(signOut).toHaveBeenCalledOnce();
    expect(onSignedOut).toHaveBeenCalledOnce();
    expect(signOut.mock.invocationCallOrder[0]).toBeLessThan(
      onSignedOut.mock.invocationCallOrder[0] ?? 0,
    );
  });
});
