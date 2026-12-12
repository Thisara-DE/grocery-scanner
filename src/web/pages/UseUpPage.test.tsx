import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Command } from '../../domain/commands';
import {
  addCommand,
  bestBefore,
  CHICKPEAS_BARCODE,
  consumeCommand,
  stk,
  uuid,
} from '../../domain/test-helpers';
import * as api from '../api';
import { messageFor } from '../messages';
import { snapshotFrom } from '../test-snapshot';
import { PantryProvider } from '../usePantry';
import { UseUpPage } from './UseUpPage';

// The real reader needs a camera; this stand-in reads a code when a button is pressed and shows
// the two props the page controls.
vi.mock('../components/CameraReader', () => ({
  CameraReader: (props: {
    onCode: (raw: string, profile: 'camera_builtin') => void;
    paused?: boolean;
    forceLibrary?: boolean;
  }) => (
    <section aria-label="Camera">
      <button type="button" onClick={() => props.onCode('036000291452', 'camera_builtin')}>
        Read tomatoes
      </button>
      <button type="button" onClick={() => props.onCode('028000033170', 'camera_builtin')}>
        Read unknown
      </button>
      <p>{props.forceLibrary === true ? 'Library forced' : 'Own reader'}</p>
      <p>{props.paused === true ? 'Reader paused' : 'Reader listening'}</p>
    </section>
  ),
}));

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  getPantry: vi.fn(),
  postOperation: vi.fn(),
}));

const getPantry = vi.mocked(api.getPantry);
const postOperation = vi.mocked(api.postOperation);

const tomatoes = {
  newProduct: {
    name: 'Mutti crushed tomatoes',
    barcode: CHICKPEAS_BARCODE,
    netQuantity: 28,
    netUnit: 'oz',
  },
};
const pantry = snapshotFrom([
  addCommand(1, { product: tomatoes, quantity: 2, dates: [bestBefore('2027-06', 'month')] }),
]);
const afterOneUse = snapshotFrom([
  addCommand(1, { product: tomatoes, quantity: 2, dates: [bestBefore('2027-06', 'month')] }),
  consumeCommand(10, stk(1), 1),
]);

beforeEach(() => {
  getPantry.mockReset().mockResolvedValue(pantry);
  postOperation.mockReset().mockImplementation((command) =>
    Promise.resolve({
      operationId: command.operationId,
      replayed: false,
      snapshot: command.action === 'undo' ? pantry : afterOneUse,
    }),
  );
  let counter = 100;
  vi.stubGlobal('crypto', { randomUUID: () => uuid(++counter) });
});

async function renderPage(path = '/use') {
  const user = userEvent.setup();
  render(
    <PantryProvider>
      <MemoryRouter initialEntries={[path]}>
        <UseUpPage />
      </MemoryRouter>
    </PantryProvider>,
  );
  // The reader waits for the pantry, so wait for it before any test reads a code.
  await screen.findByText('Reader listening');
  return user;
}

function posted(index: number): Command {
  const call = postOperation.mock.calls[index];
  if (call === undefined) throw new Error(`postOperation call ${index} did not happen`);
  return call[0];
}

describe('UseUpPage', () => {
  it('has the heading, a way back and the typed field', async () => {
    await renderPage();

    expect(screen.getByRole('heading', { level: 1, name: 'Use up' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the pantry' })).toHaveAttribute('href', '/');
    expect(screen.getByLabelText('Type a barcode instead')).toBeInTheDocument();
  });

  it('keeps the camera paused until the pantry has loaded', async () => {
    getPantry.mockReturnValue(new Promise(() => undefined));
    render(
      <PantryProvider>
        <MemoryRouter initialEntries={['/use']}>
          <UseUpPage />
        </MemoryRouter>
      </PantryProvider>,
    );

    expect(screen.getByText('Reader paused')).toBeInTheDocument();
    expect(screen.getByText('Loading the pantry…')).toBeInTheDocument();
  });

  it('shows the card with its buttons after a read', async () => {
    const user = await renderPage();

    await user.click(screen.getByRole('button', { name: 'Read tomatoes' }));

    expect(await screen.findByText('Took 1: Mutti crushed tomatoes, 28 oz')).toBeInTheDocument();
    expect(screen.getByText('1 left · best before Jun 2027 · Kitchen Pantry')).toBeInTheDocument();
    for (const name of ['Undo', 'Threw it away instead', '+1 more']) {
      expect(screen.getByRole('button', { name })).toBeEnabled();
    }
    expect(screen.queryByRole('heading', { name: 'Earlier this visit' })).not.toBeInTheDocument();
  });

  it('turns the card into Undone, without an Undo button, when it is undone', async () => {
    const user = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Read tomatoes' }));

    await user.click(await screen.findByRole('button', { name: 'Undo' }));

    expect(await screen.findByText('Undone')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(posted(1)).toMatchObject({ action: 'undo', targetOperationId: uuid(101) });
  });

  it('moves the older card under "Earlier this visit" after another read', async () => {
    const user = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Read tomatoes' }));
    await screen.findByText('Took 1: Mutti crushed tomatoes, 28 oz');

    await user.click(screen.getByRole('button', { name: 'Read unknown' }));

    const heading = await screen.findByRole('heading', { name: 'Earlier this visit' });
    const earlier = heading.parentElement;
    if (earlier === null) throw new Error('the heading has no section');
    expect(within(earlier).getByText('Took 1: Mutti crushed tomatoes, 28 oz')).toBeInTheDocument();
    expect(
      screen.getByText('Not in the pantry: 028000033170. Nothing was changed.'),
    ).toBeInTheDocument();
  });

  it('offers to add what is not in the pantry', async () => {
    const user = await renderPage();

    await user.click(screen.getByRole('button', { name: 'Read unknown' }));

    expect(await screen.findByRole('link', { name: 'Add it instead' })).toHaveAttribute(
      'href',
      '/add',
    );
  });

  it('offers Retry after a lost answer, and Retry sends the same operation id', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('network_error', 'down'));
    const user = await renderPage();

    await user.click(screen.getByRole('button', { name: 'Read tomatoes' }));
    expect(await screen.findByText(messageFor('network_error'))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Took 1: Mutti crushed tomatoes, 28 oz')).toBeInTheDocument();
    expect(posted(1)).toEqual(posted(0));
  });

  it('keeps Retry on a failed card under "Earlier this visit"', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('network_error', 'down'));
    const user = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Read tomatoes' }));
    await screen.findByText(messageFor('network_error'));
    await user.click(screen.getByRole('button', { name: 'Read unknown' }));
    const heading = await screen.findByRole('heading', { name: 'Earlier this visit' });
    const earlier = heading.parentElement;
    if (earlier === null) throw new Error('the heading has no section');

    await user.click(within(earlier).getByRole('button', { name: 'Retry' }));

    expect(await within(earlier).findByText('Took 1: Mutti crushed tomatoes, 28 oz')).toBeVisible();
    expect(posted(2)).toEqual(posted(0));
  });

  it('says Saving… while a post is in flight, and stops when it is done', async () => {
    let finish: (value: Awaited<ReturnType<typeof api.postOperation>>) => void = () => undefined;
    postOperation.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const user = await renderPage();
    expect(screen.queryByText('Saving…')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Read tomatoes' }));

    expect(screen.getByRole('status')).toHaveTextContent('Saving…');

    await act(async () => {
      finish({ operationId: uuid(101), replayed: false, snapshot: afterOneUse });
    });
    expect(await screen.findByText('Took 1: Mutti crushed tomatoes, 28 oz')).toBeInTheDocument();
    expect(screen.queryByText('Saving…')).not.toBeInTheDocument();
  });

  it('shows the words for a taken last package, with no Retry', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('insufficient_stock', 'none'));
    const user = await renderPage();

    await user.click(screen.getByRole('button', { name: 'Read tomatoes' }));

    expect(await screen.findByText(messageFor('insufficient_stock'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Took 1/)).not.toBeInTheDocument();
  });

  it('sends a typed barcode as a keyboard scan', async () => {
    const user = await renderPage();

    await user.click(screen.getByLabelText('Type a barcode instead'));
    await user.paste(CHICKPEAS_BARCODE);
    await user.keyboard('{Enter}');

    expect(await screen.findByText('Took 1: Mutti crushed tomatoes, 28 oz')).toBeInTheDocument();
    expect(posted(0)).toMatchObject({
      action: 'use',
      scan: { raw: CHICKPEAS_BARCODE, profile: 'keyboard' },
    });
  });

  it('does not open the on-screen keyboard on its own', async () => {
    await renderPage();

    expect(screen.getByLabelText('Type a barcode instead')).not.toHaveFocus();
  });

  it('leaves the choice of reader to the camera component by default', async () => {
    await renderPage('/use');
    expect(screen.getByText('Own reader')).toBeInTheDocument();
  });

  it('passes forceLibrary to the reader for ?reader=library', async () => {
    await renderPage('/use?reader=library');
    expect(screen.getByText('Library forced')).toBeInTheDocument();
  });
});

describe('UseUpPage: a typed code at a busy moment (F34)', () => {
  const STILL_SAVING = 'Still saving. Scan that one again.';

  /** The first post waits until the test answers it; the rest answer at once. */
  function holdFirstPost() {
    let answer: () => void = () => undefined;
    postOperation.mockReset().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () =>
            resolve({ operationId: uuid(101), replayed: false, snapshot: afterOneUse });
        }),
    );
    postOperation.mockImplementation((command) =>
      Promise.resolve({ operationId: command.operationId, replayed: false, snapshot: afterOneUse }),
    );
    return () => act(async () => answer());
  }

  async function type(user: ReturnType<typeof userEvent.setup>, code: string) {
    await user.click(screen.getByLabelText('Type a barcode instead'));
    await user.paste(code);
    await user.keyboard('{Enter}');
  }

  it('posts a typed code that came during a post once it is done, and gives it a card', async () => {
    const finishFirst = holdFirstPost();
    const user = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Read tomatoes' }));
    expect(screen.getByText('Saving…')).toBeInTheDocument();

    await type(user, CHICKPEAS_BARCODE);
    expect(postOperation).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(STILL_SAVING)).not.toBeInTheDocument();
    // The field is empty again, as after any scan.
    expect(screen.getByLabelText('Type a barcode instead')).toHaveValue('');

    await finishFirst();

    expect(await screen.findByRole('heading', { name: 'Earlier this visit' })).toBeInTheDocument();
    expect(postOperation).toHaveBeenCalledTimes(2);
    expect(posted(1)).toMatchObject({
      action: 'use',
      scan: { raw: CHICKPEAS_BARCODE, profile: 'keyboard' },
    });
  });

  it('takes a typed code that came before the pantry loaded, once it has', async () => {
    let load: (value: typeof pantry) => void = () => undefined;
    getPantry.mockReturnValue(new Promise((resolve) => (load = resolve)));
    const user = userEvent.setup();
    render(
      <PantryProvider>
        <MemoryRouter initialEntries={['/use']}>
          <UseUpPage />
        </MemoryRouter>
      </PantryProvider>,
    );
    expect(screen.getByText('Loading the pantry…')).toBeInTheDocument();

    await type(user, CHICKPEAS_BARCODE);
    expect(postOperation).not.toHaveBeenCalled();

    await act(async () => load(pantry));

    expect(await screen.findByText('Took 1: Mutti crushed tomatoes, 28 oz')).toBeInTheDocument();
    expect(posted(0)).toMatchObject({ scan: { raw: CHICKPEAS_BARCODE, profile: 'keyboard' } });
  });

  it('says so when a third code comes while one is held, and does not post it', async () => {
    const finishFirst = holdFirstPost();
    const user = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Read tomatoes' }));
    await type(user, CHICKPEAS_BARCODE);

    await type(user, '028000033170');

    expect(screen.getByText(STILL_SAVING)).toHaveAttribute('role', 'status');

    await finishFirst();

    expect(await screen.findByRole('heading', { name: 'Earlier this visit' })).toBeInTheDocument();
    expect(postOperation).toHaveBeenCalledTimes(2);
    expect(posted(1)).toMatchObject({ scan: { raw: CHICKPEAS_BARCODE } });
    expect(screen.queryByText(STILL_SAVING)).not.toBeInTheDocument();
  });
});
