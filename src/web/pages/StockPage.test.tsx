import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Command } from '../../domain/commands';
import {
  addCommand,
  attachScanCommand,
  bestBefore,
  clearCategoryCommand,
  consumeCommand,
  prd,
  recountCommand,
  setCategoryCommand,
  stk,
  undoCommand,
  uuid,
} from '../../domain/test-helpers';
import type { PantrySnapshot, SortingStatus } from '../../server/service';
import * as api from '../api';
import { messageFor } from '../messages';
import { snapshotFrom } from '../test-snapshot';
import { PantryProvider, usePantry } from '../usePantry';
import { StockPage } from './StockPage';

// Keep the real ApiError, replace only the calls that would use the network.
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  getPantry: vi.fn(),
  postOperation: vi.fn(),
}));

const getPantry = vi.mocked(api.getPantry);
const postOperation = vi.mocked(api.postOperation);

const STOCK_ID = stk(1);
const SCRIPT_SCAN = '<script>alert(1)</script>';
const URL_SCAN = 'https://example.com';
const GS1_SCAN = '0112345678901231\x1d21ABC';

/** 5 chickpeas, one date typed from the label, one read from a barcode, three odd scans. */
const fiveChickpeas = addCommand(1, {
  quantity: 5,
  location: 'Garage shelf',
  manufacturerLot: 'LOT-7',
  dates: [
    bestBefore('2027-06-30', 'day'),
    { ...bestBefore('2028-03', 'month'), dateKind: 'use_by', sourceType: 'barcode' },
  ],
  scans: [SCRIPT_SCAN, URL_SCAN, GS1_SCAN],
});
const initial = snapshotFrom([fiveChickpeas]);

/** What the server would send back after `commands` on top of the five chickpeas. */
const after = (...commands: Command[]) => snapshotFrom([fiveChickpeas, ...commands]);

beforeEach(() => {
  getPantry.mockReset().mockResolvedValue(initial);
  postOperation.mockReset();
  // Ids in order: uuid(101), uuid(102), ... so a test can say which operation id it expects.
  // They start at 100 so they never equal an id used inside a snapshot.
  let counter = 100;
  vi.stubGlobal('crypto', { randomUUID: () => uuid(++counter) });
});

/** Makes the next postOperation call succeed with this snapshot. */
function answerWith(snapshot: PantrySnapshot) {
  postOperation.mockImplementationOnce((command) =>
    Promise.resolve({ operationId: command.operationId, replayed: false, snapshot }),
  );
}

function RevisionProbe() {
  const { snapshot } = usePantry();
  return <p>Revision {snapshot?.revision ?? 'none'}</p>;
}

function renderStock(stockId = STOCK_ID) {
  const user = userEvent.setup();
  render(
    <PantryProvider>
      <MemoryRouter initialEntries={[`/stock/${encodeURIComponent(stockId)}`]}>
        <Routes>
          <Route path="/stock/:stockId" element={<StockPage />} />
        </Routes>
        <RevisionProbe />
      </MemoryRouter>
    </PantryProvider>,
  );
  return user;
}

type User = ReturnType<typeof userEvent.setup>;

/** Renders and waits until the page has the stock row. */
async function openPage(stockId = STOCK_ID) {
  const user = renderStock(stockId);
  await screen.findByRole('heading', { level: 1 });
  return user;
}

function posted(index: number): Command {
  const call = postOperation.mock.calls[index];
  if (call === undefined) throw new Error(`postOperation call ${index} did not happen`);
  return call[0];
}

/** Waits for the confirmation line (the history lists the same words, so look only there). */
const confirmed = (text: string) =>
  waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(text));
const section = (name: string) => screen.getByRole('region', { name });
const historyItems = () => within(section('History')).getAllByRole('listitem');
const undoButtons = () => screen.queryAllByRole('button', { name: 'Undo' });
const useButton = () => screen.getByRole('button', { name: 'Use / remove' });
const recountButton = () => screen.getByRole('button', { name: 'Recount' });
const quantityField = () => screen.getByLabelText('Quantity');
const countedField = () => screen.getByLabelText('Counted quantity');
const attachField = () => screen.getByLabelText('Scan or type a barcode');
const typeSelect = () => screen.getByRole('combobox', { name: 'Type' });
const newTypeField = () => screen.getByLabelText('New type');
const saveTypeButton = () => screen.getByRole('button', { name: 'Save type' });

/** Replaces the number in a number field (the field starts with a value in it). */
async function setNumber(user: User, field: HTMLElement, value: string) {
  await user.clear(field);
  if (value !== '') await user.type(field, value);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');
/** "8 Dec 2026, 14:05" in the test machine's own time zone, built without Intl. */
function localDateTime(iso: string): string {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

describe('StockPage: what it shows', () => {
  it('shows the product, location, lot and quantity, with a link back', async () => {
    await openPage();

    expect(screen.getByRole('heading', { level: 1, name: 'Chickpeas' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the pantry' })).toHaveAttribute('href', '/');
    expect(screen.getByText('Garage shelf')).toBeInTheDocument();
    expect(screen.getByText('LOT-7')).toBeInTheDocument();
    expect(screen.getByText('Quantity 5')).toBeInTheDocument();
  });

  it('shows every date with its kind and where it came from', async () => {
    await openPage();

    const dates = within(section('Dates')).getAllByRole('listitem');
    expect(dates).toHaveLength(2);
    expect(dates[0]).toHaveTextContent('Best before 30 Jun 2027');
    expect(dates[0]).toHaveTextContent('Typed from the label');
    expect(dates[1]).toHaveTextContent('Use by Mar 2028');
    expect(dates[1]).toHaveTextContent('Read from the barcode');
  });

  it('has its polite status region on the page, empty, before any action runs', async () => {
    await openPage();

    // Screen readers announce text put into a region that was already there; one that is added
    // together with its text (or hidden while empty) is often not announced.
    const status = screen.getByRole('status');
    expect(status).toBeInTheDocument();
    expect(status).toBeEmptyDOMElement();
    expect(status).toBeVisible();
    expect(postOperation).not.toHaveBeenCalled();
  });

  it('shows "Date unknown" when no date was recorded', async () => {
    getPantry.mockResolvedValue(snapshotFrom([addCommand(1, { dates: [] })]));
    await openPage();

    expect(within(section('Dates')).getByText('Date unknown')).toBeInTheDocument();
  });

  it('shows a source it does not know as it was recorded', async () => {
    const snapshot = snapshotFrom([fiveChickpeas]);
    snapshot.dates = snapshot.dates.map((date) => ({ ...date, source_type: 'imported' }));
    getPantry.mockResolvedValue(snapshot);
    await openPage();

    expect(within(section('Dates')).getAllByText(/imported/)).toHaveLength(2);
  });

  it('shows scans as text, with control characters made visible', async () => {
    await openPage();

    const scans = within(section('Scans')).getAllByRole('listitem');
    expect(scans.map((item) => item.textContent)).toEqual([
      SCRIPT_SCAN,
      URL_SCAN,
      '0112345678901231\\x1D21ABC',
    ]);
    for (const code of section('Scans').querySelectorAll('li > code')) {
      expect(code).toBeInTheDocument();
    }
  });

  it('renders a scanned script as text and never as an element', async () => {
    await openPage();

    expect(document.querySelector('script')).toBeNull();
    expect(within(section('Scans')).getByText(SCRIPT_SCAN)).toBeInTheDocument();
  });

  it('renders a scanned URL as text, not as a link', async () => {
    await openPage();

    expect(within(section('Scans')).getByText(URL_SCAN)).toBeInTheDocument();
    expect(section('Scans').querySelector('a')).toBeNull();
    expect(screen.queryByRole('link', { name: /example\.com/ })).toBeNull();
  });
});

describe('StockPage: loading, errors and a missing entry', () => {
  it('shows "Loading" until the pantry has arrived', async () => {
    let finish: (snapshot: PantrySnapshot) => void = () => undefined;
    getPantry.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderStock();

    expect(screen.getByText('Loading')).toBeInTheDocument();
    expect(screen.queryByText('This stock entry was not found')).toBeNull();
    finish(initial);
    expect(await screen.findByRole('heading', { level: 1, name: 'Chickpeas' })).toBeInTheDocument();
  });

  it('shows the shared error banner with Retry when the pantry cannot be loaded', async () => {
    getPantry.mockRejectedValueOnce(new api.ApiError('network_error', 'offline'));
    const user = renderStock();

    expect(await screen.findByRole('alert')).toHaveTextContent(messageFor('network_error'));
    expect(screen.queryByText('This stock entry was not found')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Chickpeas' })).toBeInTheDocument();
  });

  it('says so, with a link back, for a stock id that is not in the pantry', async () => {
    renderStock('stk_missing');

    expect(await screen.findByText('This stock entry was not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the pantry' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('button', { name: 'Use / remove' })).toBeNull();
  });
});

describe('StockPage: use / remove', () => {
  it('posts a use of 1 and shows the new count', async () => {
    answerWith(after(consumeCommand(2, STOCK_ID, 1)));
    const user = await openPage();

    await user.click(useButton());

    expect(postOperation).toHaveBeenCalledTimes(1);
    expect(posted(0)).toEqual({
      action: 'use',
      operationId: uuid(101),
      stockId: STOCK_ID,
      quantity: 1,
      reason: 'used',
    });
    expect(await screen.findByText('Quantity 4')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Used 1');
    expect(screen.getByText('Revision 2')).toBeInTheDocument();
  });

  it('sends the chosen reason and quantity', async () => {
    answerWith(after(consumeCommand(2, STOCK_ID, 3, 'donated')));
    const user = await openPage();

    await setNumber(user, quantityField(), '3');
    await user.click(screen.getByRole('radio', { name: 'Donated' }));
    await user.click(useButton());

    expect(posted(0)).toMatchObject({ action: 'use', quantity: 3, reason: 'donated' });
    await confirmed('Donated 3');
  });

  it('offers used, discarded and donated, with used chosen to start', async () => {
    await openPage();

    expect(screen.getByRole('radio', { name: 'Used' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Discarded' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'Donated' })).not.toBeChecked();
  });

  it('blocks a quantity above the count, with a message and no request', async () => {
    const user = await openPage();

    await setNumber(user, quantityField(), '6');
    await user.click(useButton());

    expect(postOperation).not.toHaveBeenCalled();
    expect(screen.getByText('There are only 5 in stock')).toBeInTheDocument();
    expect(quantityField()).toHaveAttribute('aria-invalid', 'true');
  });

  it.each([['0'], ['']])('blocks a quantity of "%s"', async (value) => {
    const user = await openPage();

    await setNumber(user, quantityField(), value);
    await user.click(useButton());

    expect(postOperation).not.toHaveBeenCalled();
    expect(screen.getByText('Quantity must be a whole number from 1 to 999')).toBeInTheDocument();
  });

  it('shows the message for a refused use, keeps the form, and retries with the same id', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('insufficient_stock', 'raw server text'));
    const user = await openPage();
    await setNumber(user, quantityField(), '2');
    await user.click(screen.getByRole('radio', { name: 'Discarded' }));

    await user.click(useButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(messageFor('insufficient_stock'));
    expect(screen.queryByText('raw server text')).toBeNull();
    expect(quantityField()).toHaveValue(2);
    expect(screen.getByRole('radio', { name: 'Discarded' })).toBeChecked();
    expect(screen.getByText('Quantity 5')).toBeInTheDocument();

    // An edit and a second try: still the same operation id, so a retry can never use it twice.
    answerWith(after(consumeCommand(2, STOCK_ID, 1, 'discarded')));
    await setNumber(user, quantityField(), '1');
    await user.click(useButton());

    await confirmed('Discarded 1');
    expect(posted(1).operationId).toBe(posted(0).operationId);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('uses a new operation id for the next use after a success', async () => {
    answerWith(after(consumeCommand(2, STOCK_ID, 1)));
    answerWith(after(consumeCommand(2, STOCK_ID, 1), consumeCommand(3, STOCK_ID, 1)));
    const user = await openPage();

    await user.click(useButton());
    await confirmed('Used 1');
    await user.click(useButton());
    await screen.findByText('Quantity 3');

    expect(posted(0).operationId).toBe(uuid(101));
    expect(posted(1).operationId).toBe(uuid(102));
  });

  it('ignores a second click while the first is still being sent', async () => {
    let finish: () => void = () => undefined;
    postOperation.mockImplementationOnce(
      (command) =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              operationId: command.operationId,
              replayed: false,
              snapshot: after(consumeCommand(2, STOCK_ID, 1)),
            });
        }),
    );
    const user = await openPage();

    await user.click(useButton());
    await user.click(useButton());
    expect(useButton()).toBeDisabled();
    finish();

    expect(await screen.findByText('Quantity 4')).toBeInTheDocument();
    expect(postOperation).toHaveBeenCalledTimes(1);
  });

  it('is not inside a form, and its buttons are plain buttons', async () => {
    await openPage();

    expect(document.querySelector('form')).toBeNull();
    for (const button of screen.getAllByRole('button')) {
      expect(button).toHaveAttribute('type', 'button');
    }
  });
});

describe('StockPage: an empty stock row', () => {
  const emptied = snapshotFrom([fiveChickpeas, consumeCommand(2, STOCK_ID, 5)]);

  it('still shows, says "None left", and cannot be used or removed from', async () => {
    getPantry.mockResolvedValue(emptied);
    await openPage();

    expect(screen.getByRole('heading', { level: 1, name: 'Chickpeas' })).toBeInTheDocument();
    expect(screen.getByText('None left')).toBeInTheDocument();
    expect(useButton()).toBeDisabled();
    expect(recountButton()).toBeEnabled();
  });

  it('can still be recounted', async () => {
    getPantry.mockResolvedValue(emptied);
    answerWith(
      snapshotFrom([fiveChickpeas, consumeCommand(2, STOCK_ID, 5), recountCommand(3, STOCK_ID, 2)]),
    );
    const user = await openPage();

    await user.type(countedField(), '2');
    await user.click(recountButton());

    expect(posted(0)).toEqual({
      action: 'recount',
      operationId: uuid(101),
      stockId: STOCK_ID,
      countedQuantity: 2,
    });
    expect(await screen.findByText('Quantity 2')).toBeInTheDocument();
    expect(screen.queryByText('None left')).toBeNull();
  });

  it('shows "None left" after the last one is used', async () => {
    answerWith(after(consumeCommand(2, STOCK_ID, 5)));
    const user = await openPage();

    await setNumber(user, quantityField(), '5');
    await user.click(useButton());

    expect(await screen.findByText('None left')).toBeInTheDocument();
    expect(useButton()).toBeDisabled();
  });
});

describe('StockPage: recount', () => {
  it('posts the counted quantity and confirms', async () => {
    answerWith(after(recountCommand(2, STOCK_ID, 7)));
    const user = await openPage();

    await user.type(countedField(), '7');
    await user.click(recountButton());

    expect(posted(0)).toEqual({
      action: 'recount',
      operationId: uuid(101),
      stockId: STOCK_ID,
      countedQuantity: 7,
    });
    expect(await screen.findByText('Quantity 7')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Recounted');
    expect(countedField()).toHaveValue(null);
  });

  it('accepts 0 and rejects an empty or too large count without a request', async () => {
    const user = await openPage();

    await user.click(recountButton());
    expect(
      screen.getByText('Counted quantity must be a whole number from 0 to 999'),
    ).toBeInTheDocument();
    await user.type(countedField(), '1000');
    await user.click(recountButton());
    expect(postOperation).not.toHaveBeenCalled();

    answerWith(after(recountCommand(2, STOCK_ID, 0)));
    await setNumber(user, countedField(), '0');
    await user.click(recountButton());
    expect(posted(0)).toMatchObject({ action: 'recount', countedQuantity: 0 });
  });

  it('keeps the count and shows the message when the save fails', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('network_error', 'offline'));
    const user = await openPage();

    await user.type(countedField(), '4');
    await user.click(recountButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(messageFor('network_error'));
    expect(countedField()).toHaveValue(4);
  });
});

describe('StockPage: after an uncertain failure', () => {
  it('loads the pantry again and sends the next attempt as a new operation after a reused id', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('operation_id_reused', 'x'));
    const user = await openPage();
    await user.type(countedField(), '4');
    await user.click(recountButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(messageFor('operation_id_reused'));
    await waitFor(() => expect(getPantry).toHaveBeenCalledTimes(2));

    answerWith(after(recountCommand(2, STOCK_ID, 4)));
    await user.click(recountButton());

    await waitFor(() => expect(postOperation).toHaveBeenCalledTimes(2));
    expect(posted(1).operationId).not.toBe(posted(0).operationId);
  });

  it('loads the pantry again after a network error but keeps the id for the retry', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('network_error', 'offline'));
    const user = await openPage();
    await user.type(countedField(), '4');
    await user.click(recountButton());
    await screen.findByRole('alert');
    await waitFor(() => expect(getPantry).toHaveBeenCalledTimes(2));

    answerWith(after(recountCommand(2, STOCK_ID, 4)));
    await user.click(recountButton());

    await waitFor(() => expect(postOperation).toHaveBeenCalledTimes(2));
    expect(posted(1).operationId).toBe(posted(0).operationId);
  });

  it('does not load the pantry again after a refusal that is certain', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('insufficient_stock', 'x'));
    const user = await openPage();
    await user.click(useButton());

    await screen.findByRole('alert');
    expect(getPantry).toHaveBeenCalledTimes(1);
  });
});

describe('StockPage: attach barcode', () => {
  it('posts the exact raw text on Enter and confirms', async () => {
    const raw = ' 036000291452\x1d99 ';
    answerWith(snapshotFrom([fiveChickpeas, attachScanCommand(2, STOCK_ID, raw)]));
    const user = await openPage();

    await user.click(attachField());
    await user.paste(raw);
    await user.keyboard('{Enter}');

    expect(postOperation).toHaveBeenCalledTimes(1);
    expect(posted(0)).toEqual({
      action: 'attach_scan',
      operationId: uuid(101),
      stockId: STOCK_ID,
      raw,
    });
    expect(await screen.findByText('Barcode attached')).toBeInTheDocument();
    expect(within(section('Scans')).getAllByRole('listitem')).toHaveLength(4);
  });

  it('does nothing for an empty scan', async () => {
    const user = await openPage();

    await user.type(attachField(), '{Enter}');

    expect(postOperation).not.toHaveBeenCalled();
  });

  it('refuses a scan that is too long, with a message and no request', async () => {
    const user = await openPage();

    await user.click(attachField());
    await user.paste('1'.repeat(4097));
    await user.keyboard('{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Scan must be 4096 characters or fewer',
    );
    expect(postOperation).not.toHaveBeenCalled();
  });

  it('shows the message when attaching fails', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('unknown_stock', 'x'));
    const user = await openPage();

    await user.type(attachField(), '12345{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent(messageFor('unknown_stock'));
  });
});

describe('StockPage: a scanner while a button has focus', () => {
  it('sends the digits to the attach field and does not press the focused button', async () => {
    answerWith(snapshotFrom([fiveChickpeas, attachScanCommand(2, STOCK_ID, '4006381333931')]));
    const user = await openPage();
    useButton().focus();

    await user.keyboard('4006381333931{Enter}');

    expect(postOperation).toHaveBeenCalledTimes(1);
    expect(posted(0)).toMatchObject({ action: 'attach_scan', raw: '4006381333931' });
    expect(await screen.findByText('Barcode attached')).toBeInTheDocument();
  });

  it('does not press Recount when a scan ends with Enter', async () => {
    const user = await openPage();
    await user.type(countedField(), '3');
    recountButton().focus();

    await user.keyboard('{Enter}');

    expect(postOperation).not.toHaveBeenCalled();
  });
});

describe('StockPage: history', () => {
  /** Gives each movement its own time, 1 minute apart, oldest first. */
  function withTimes(snapshot: PantrySnapshot): PantrySnapshot {
    return {
      ...snapshot,
      movements: snapshot.movements.map((movement, index) => ({
        ...movement,
        occurred_at: new Date(Date.UTC(2026, 11, 8, 9, index)).toISOString(),
      })),
    };
  }

  it('describes every kind of movement, newest first, with a local date and time', async () => {
    const snapshot = withTimes(
      snapshotFrom([
        fiveChickpeas,
        consumeCommand(2, STOCK_ID, 1),
        consumeCommand(3, STOCK_ID, 2, 'discarded'),
        consumeCommand(4, STOCK_ID, 1, 'donated'),
        recountCommand(5, STOCK_ID, 3), // from 1 to 3: 2 added
        recountCommand(6, STOCK_ID, 3), // no change
        recountCommand(7, STOCK_ID, 1), // 2 removed
        undoCommand(8, 2),
        addCommand(9, { mode: 'initial_count', quantity: 4, location: 'Garage shelf' }),
      ]),
    );
    getPantry.mockResolvedValue(snapshot);
    await openPage();

    const items = historyItems();
    const text = items.map((item) => item.textContent ?? '');
    const iso = (index: number) => snapshot.movements[index]!.occurred_at;

    // The last movement belongs to another stock row, so it is not listed.
    expect(items).toHaveLength(8);
    expect(text[0]).toContain(localDateTime(iso(7)));
    expect(text[0]).toContain('Undone');
    expect(text[1]).toContain('Recounted: 2 removed');
    expect(text[2]).toContain('Recounted: no change');
    expect(text[3]).toContain('Recounted: 2 added');
    expect(text[4]).toContain('Donated 1');
    expect(text[5]).toContain('Discarded 2');
    expect(text[6]).toContain('Used 1');
    expect(text[7]).toContain('Added 5 (purchase)');
    expect(text[7]).toContain(localDateTime(iso(0)));
    expect(text[7]).toMatch(/^\d{1,2} [A-Z][a-z]{2} 2026, \d{2}:\d{2}/);
  });

  it('describes an initial count', async () => {
    getPantry.mockResolvedValue(
      snapshotFrom([addCommand(1, { mode: 'initial_count', quantity: 3 })]),
    );
    await openPage();

    expect(historyItems()[0]).toHaveTextContent('Added 3 (pantry count)');
  });

  it('puts movements with the same time in order of their movement id, newest first', async () => {
    // snapshotFrom gives every movement the same time.
    getPantry.mockResolvedValue(
      snapshotFrom([fiveChickpeas, consumeCommand(2, STOCK_ID, 1), consumeCommand(3, STOCK_ID, 2)]),
    );
    await openPage();

    const text = historyItems().map((item) => item.textContent ?? '');
    expect(text[0]).toContain('Used 2');
    expect(text[1]).toContain('Used 1');
    expect(text[2]).toContain('Added 5');
  });

  it('puts an Undo button on adds, uses and recounts, but not on an undo', async () => {
    getPantry.mockResolvedValue(
      snapshotFrom([fiveChickpeas, consumeCommand(2, STOCK_ID, 1), recountCommand(3, STOCK_ID, 9)]),
    );
    await openPage();
    expect(undoButtons()).toHaveLength(3);
  });

  it('takes the Undo button away from an entry that was undone, and from the undo itself', async () => {
    getPantry.mockResolvedValue(
      snapshotFrom([fiveChickpeas, consumeCommand(2, STOCK_ID, 1), undoCommand(3, 2)]),
    );
    await openPage();

    // Newest first: undo (no button), the undone use (no button), the add (button).
    const items = historyItems();
    expect(items).toHaveLength(3);
    expect(within(items[0]!).queryByRole('button')).toBeNull();
    expect(within(items[1]!).queryByRole('button')).toBeNull();
    expect(within(items[2]!).getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it("posts the target operation id, then hides that entry's Undo", async () => {
    const used = [consumeCommand(2, STOCK_ID, 1)];
    getPantry.mockResolvedValue(snapshotFrom([fiveChickpeas, ...used]));
    answerWith(snapshotFrom([fiveChickpeas, ...used, undoCommand(3, 2)]));
    const user = await openPage();
    expect(undoButtons()).toHaveLength(2);

    // The use is the newest entry, so it comes first.
    await user.click(within(historyItems()[0]!).getByRole('button', { name: 'Undo' }));

    expect(posted(0)).toEqual({
      action: 'undo',
      operationId: uuid(101),
      targetOperationId: uuid(2),
    });
    expect(await screen.findByText('Quantity 5')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Undone');
    expect(undoButtons()).toHaveLength(1);
    expect(within(historyItems()[2]!).getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('shows the message for a refused undo, keeps the button and retries with the same id', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('undo_would_go_negative', 'x'));
    getPantry.mockResolvedValue(snapshotFrom([fiveChickpeas, consumeCommand(2, STOCK_ID, 5)]));
    const user = await openPage();
    const addEntryUndo = () => within(historyItems()[1]!).getByRole('button', { name: 'Undo' });

    await user.click(addEntryUndo());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      messageFor('undo_would_go_negative'),
    );
    expect(undoButtons()).toHaveLength(2);

    postOperation.mockRejectedValueOnce(new api.ApiError('network_error', 'x'));
    await user.click(addEntryUndo());
    await screen.findByText(messageFor('network_error'));
    expect(posted(1).operationId).toBe(posted(0).operationId);
  });
});

describe('StockPage: type', () => {
  const PRODUCT_ID = prd(1);
  const working: SortingStatus = { state: 'working', gaveUp: [] };
  const byClaude = (n: number) =>
    setCategoryCommand(n, PRODUCT_ID, 'Canned beans', 'derived_estimate');
  const byPerson = (n: number, category: string) =>
    setCategoryCommand(n, PRODUCT_ID, category, 'household_action');
  /** The chickpeas after `more`, with sorting on, so the sort-again choice is offered. */
  const sorting = (...more: Command[]) =>
    snapshotFrom([fiveChickpeas, ...more], '2026-12-08', working);

  it('the select starts on the product type, or on "Not sorted" when it has none', async () => {
    await openPage();
    expect(typeSelect()).toHaveDisplayValue('Not sorted');
    expect(saveTypeButton()).toBeDisabled();
  });

  it('starts on the product\'s own type, with no "Not sorted" choice left', async () => {
    getPantry.mockResolvedValue(sorting(byClaude(2)));
    await openPage();

    expect(typeSelect()).toHaveDisplayValue('Canned beans');
    expect(screen.queryByRole('option', { name: 'Not sorted' })).toBeNull();
  });

  it("lists a person's own type, and the starting types", async () => {
    getPantry.mockResolvedValue(snapshotFrom([fiveChickpeas, byPerson(2, 'Weekend bakes')]));
    await openPage();

    expect(typeSelect()).toHaveDisplayValue('Weekend bakes');
    expect(screen.getByRole('option', { name: 'Soups' })).toBeInTheDocument();
  });

  it('saving a listed type sends set_category with source household_action', async () => {
    answerWith(snapshotFrom([fiveChickpeas, byPerson(2, 'Soups')]));
    const user = await openPage();

    await user.selectOptions(typeSelect(), 'Soups');
    await user.click(saveTypeButton());

    expect(posted(0)).toEqual({
      action: 'set_category',
      operationId: uuid(101),
      productId: PRODUCT_ID,
      category: 'Soups',
      source: 'household_action',
    });
    await confirmed('Type saved');
    expect(typeSelect()).toHaveDisplayValue('Soups');
  });

  it('a new type that matches a known one apart from capitals is sent with the known spelling', async () => {
    answerWith(snapshotFrom([fiveChickpeas, byPerson(2, 'Soups')]));
    const user = await openPage();

    await user.selectOptions(typeSelect(), 'New type…');
    await user.type(newTypeField(), ' soups ');
    await user.click(saveTypeButton());

    expect(posted(0)).toMatchObject({ action: 'set_category', category: 'Soups' });
    await confirmed('Type saved');
    // The New type field goes away once the type is saved.
    expect(screen.queryByLabelText('New type')).toBeNull();
  });

  it('saves a genuinely new type as typed, trimmed', async () => {
    answerWith(snapshotFrom([fiveChickpeas, byPerson(2, 'Frozen meals')]));
    const user = await openPage();

    await user.selectOptions(typeSelect(), 'New type…');
    await user.type(newTypeField(), '  Frozen meals ');
    await user.click(saveTypeButton());

    expect(posted(0)).toMatchObject({ category: 'Frozen meals' });
    await confirmed('Type saved');
    expect(typeSelect()).toHaveDisplayValue('Frozen meals');
  });

  it('an empty new type shows an error and sends nothing', async () => {
    const user = await openPage();

    await user.selectOptions(typeSelect(), 'New type…');
    await user.type(newTypeField(), '   ');
    await user.click(saveTypeButton());

    expect(postOperation).not.toHaveBeenCalled();
    expect(screen.getByText('Type is required')).toBeInTheDocument();
    expect(newTypeField()).toHaveAttribute('aria-invalid', 'true');

    // Typing again takes the message away.
    await user.type(newTypeField(), 'x');
    expect(screen.queryByText('Type is required')).toBeNull();
  });

  it('limits the new type to 60 characters', async () => {
    const user = await openPage();

    await user.selectOptions(typeSelect(), 'New type…');

    expect(newTypeField()).toHaveAttribute('maxlength', '60');
  });

  it('shows the message for a refused save and keeps the choice', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('unknown_product', 'x'));
    const user = await openPage();

    await user.selectOptions(typeSelect(), 'Soups');
    await user.click(saveTypeButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(messageFor('unknown_product'));
    expect(typeSelect()).toHaveDisplayValue('Soups');
  });

  it('"Let Claude sort it again" sends clear_category for that product', async () => {
    getPantry.mockResolvedValue(sorting(byClaude(2)));
    answerWith(sorting(byClaude(2), clearCategoryCommand(3, { productId: PRODUCT_ID })));
    const user = await openPage();

    await user.selectOptions(typeSelect(), 'Let Claude sort it again');
    await user.click(saveTypeButton());

    expect(posted(0)).toEqual({
      action: 'clear_category',
      operationId: uuid(101),
      target: { productId: PRODUCT_ID },
    });
    await confirmed('Claude will sort it again');
    expect(typeSelect()).toHaveDisplayValue('Not sorted');
  });

  it("can hand a person's own type back to Claude", async () => {
    getPantry.mockResolvedValue(sorting(byPerson(2, 'Weekend bakes')));
    answerWith(
      sorting(byPerson(2, 'Weekend bakes'), clearCategoryCommand(3, { productId: PRODUCT_ID })),
    );
    const user = await openPage();

    await user.selectOptions(typeSelect(), 'Let Claude sort it again');
    await user.click(saveTypeButton());

    expect(posted(0)).toMatchObject({
      action: 'clear_category',
      target: { productId: PRODUCT_ID },
    });
  });

  it('has no "Let Claude sort it again" when sorting is off', async () => {
    await openPage();

    expect(screen.queryByRole('option', { name: 'Let Claude sort it again' })).toBeNull();
    expect(screen.getByRole('option', { name: 'New type…' })).toBeInTheDocument();
  });

  it.each(['working', 'paused'] as const)(
    'has "Let Claude sort it again" when sorting is %s',
    async (state) => {
      getPantry.mockResolvedValue(
        snapshotFrom([fiveChickpeas], '2026-12-08', { state, gaveUp: [] }),
      );
      await openPage();

      expect(screen.getByRole('option', { name: 'Let Claude sort it again' })).toBeInTheDocument();
    },
  );

  it('a retry after a timeout reuses the operation id', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('network_error', 'offline'));
    const user = await openPage();
    await user.selectOptions(typeSelect(), 'Soups');
    await user.click(saveTypeButton());
    await screen.findByRole('alert');

    answerWith(snapshotFrom([fiveChickpeas, byPerson(2, 'Soups')]));
    await user.click(saveTypeButton());

    await confirmed('Type saved');
    expect(posted(1).operationId).toBe(posted(0).operationId);
  });

  it('a retry of "sort it again" after a timeout reuses the operation id', async () => {
    getPantry.mockResolvedValue(sorting(byClaude(2)));
    postOperation.mockRejectedValueOnce(new api.ApiError('network_error', 'offline'));
    const user = await openPage();
    await user.selectOptions(typeSelect(), 'Let Claude sort it again');
    await user.click(saveTypeButton());
    await screen.findByRole('alert');

    answerWith(sorting(byClaude(2), clearCategoryCommand(3, { productId: PRODUCT_ID })));
    await user.click(saveTypeButton());

    await confirmed('Claude will sort it again');
    expect(posted(1).operationId).toBe(posted(0).operationId);
  });

  it('keeps the same Save type button after a save that changes the type, so focus stays', async () => {
    answerWith(snapshotFrom([fiveChickpeas, byPerson(2, 'Soups')]));
    const user = await openPage();
    const button = saveTypeButton();

    await user.selectOptions(typeSelect(), 'Soups');
    await user.click(button);
    await confirmed('Type saved');

    expect(saveTypeButton()).toBe(button);
    expect(button).toBeInTheDocument();
    expect(button).toHaveFocus();
    expect(typeSelect()).toHaveDisplayValue('Soups');
  });

  it('keeps the same select after a sort again that empties the type', async () => {
    getPantry.mockResolvedValue(sorting(byClaude(2)));
    answerWith(sorting(byClaude(2), clearCategoryCommand(3, { productId: PRODUCT_ID })));
    const user = await openPage();
    const select = typeSelect();

    await user.selectOptions(select, 'Let Claude sort it again');
    await user.click(saveTypeButton());
    await confirmed('Claude will sort it again');

    expect(typeSelect()).toBe(select);
    expect(select).toHaveDisplayValue('Not sorted');
  });

  it('a different type after an uncertain failure is sent as a new operation', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('network_error', 'offline'));
    const user = await openPage();
    await user.selectOptions(typeSelect(), 'Soups');
    await user.click(saveTypeButton());
    await screen.findByRole('alert');

    answerWith(snapshotFrom([fiveChickpeas, byPerson(2, 'Baking')]));
    await user.selectOptions(typeSelect(), 'Baking');
    await user.click(saveTypeButton());

    await confirmed('Type saved');
    expect(posted(1)).toMatchObject({ category: 'Baking' });
    expect(posted(1).operationId).not.toBe(posted(0).operationId);
  });

  it('puts the failure above Save type, as Use and Recount do', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('unknown_product', 'x'));
    const user = await openPage();
    await user.selectOptions(typeSelect(), 'Soups');
    await user.click(saveTypeButton());

    const alert = await screen.findByRole('alert');
    expect(alert.compareDocumentPosition(saveTypeButton())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("a scanner's Enter in the New type field does not save", async () => {
    const user = await openPage();

    await user.selectOptions(typeSelect(), 'New type…');
    await user.type(newTypeField(), 'Frozen meals{Enter}');

    expect(postOperation).not.toHaveBeenCalled();
    expect(newTypeField()).toHaveValue('Frozen meals');
  });

  it('does not press Save type when a scan ends with Enter', async () => {
    const user = await openPage();
    await user.selectOptions(typeSelect(), 'Soups');
    saveTypeButton().focus();

    await user.keyboard('{Enter}');

    expect(postOperation).not.toHaveBeenCalled();
  });
});
