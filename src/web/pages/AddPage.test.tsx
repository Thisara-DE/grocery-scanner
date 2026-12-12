import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readBarcode } from '../../domain/barcode';
import type { Command } from '../../domain/commands';
import { addCommand, CHICKPEAS_BARCODE, uuid } from '../../domain/test-helpers';
import type { CatalogSuggestion, LookupResult } from '../../server/lookup';
import * as api from '../api';
import { messageFor } from '../messages';
import { snapshotFrom } from '../test-snapshot';
import { PantryProvider, usePantry } from '../usePantry';
import { AddPage } from './AddPage';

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
        Read chickpeas
      </button>
      <p>{props.forceLibrary === true ? 'Library forced' : 'Own reader'}</p>
      <p>{props.paused === true ? 'Reader paused' : 'Reader listening'}</p>
    </section>
  ),
}));

// Keep the real ApiError, replace only the three calls that would use the network.
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  getPantry: vi.fn(),
  lookupBarcode: vi.fn(),
  postOperation: vi.fn(),
}));

const getPantry = vi.mocked(api.getPantry);
const lookupBarcode = vi.mocked(api.lookupBarcode);
const postOperation = vi.mocked(api.postOperation);

const OTHER_GTIN_BARCODE = '4006381333931';
const URL_SCAN = 'https://example.com/p/1';

const existing = snapshotFrom([
  addCommand(1, { location: 'Garage shelf' }),
  addCommand(2, { location: 'Pantry', dates: [] }),
]);
const afterSave = snapshotFrom([addCommand(7, { quantity: 3 })]);

beforeEach(() => {
  getPantry.mockReset().mockResolvedValue(existing);
  lookupBarcode.mockReset();
  postOperation
    .mockReset()
    .mockImplementation((command) =>
      Promise.resolve({ operationId: command.operationId, replayed: false, snapshot: afterSave }),
    );
  // Ids in order: uuid(1), uuid(2), ... so a test can say which operation id it expects.
  let counter = 0;
  vi.stubGlobal('crypto', {
    randomUUID: () => uuid(++counter),
  });
});

function lookupOf(raw: string, patch: Partial<LookupResult> = {}): LookupResult {
  return {
    reading: readBarcode(raw),
    status: 'not_found',
    product: null,
    suggestion: null,
    ...patch,
  };
}

const suggestion: CatalogSuggestion = {
  name: 'Organic Chickpeas',
  brand: 'Green Farm',
  net_quantity: 400,
  net_unit: 'g',
  ingredients_text: '',
  allergens: '',
  source_type: 'product_database',
  source_ref: 'off:036000291452',
};

/** Reports the revision of the snapshot the provider holds, to see that apply() ran. */
function RevisionProbe() {
  const { snapshot } = usePantry();
  return <p>Revision {snapshot?.revision ?? 'none'}</p>;
}

function renderPage(path = '/add') {
  const user = userEvent.setup();
  render(
    <PantryProvider>
      <MemoryRouter initialEntries={[path]}>
        <AddPage />
        <RevisionProbe />
      </MemoryRouter>
    </PantryProvider>,
  );
  return user;
}

const barcodeInput = () => screen.getByLabelText('Scan or type a barcode');
const confirmButton = () => screen.getByRole('button', { name: 'Confirm' });

/** A scanner types the code and presses Enter. Paste keeps odd characters exactly as given. */
async function scan(user: ReturnType<typeof userEvent.setup>, raw: string) {
  await user.click(barcodeInput());
  await user.paste(raw);
  await user.keyboard('{Enter}');
}

type AddCommand = Extract<Command, { action: 'add' }>;

function posted(index: number): Command {
  const call = postOperation.mock.calls[index];
  if (call === undefined) throw new Error(`postOperation call ${index} did not happen`);
  return call[0];
}

function postedAdd(index: number): AddCommand {
  const command = posted(index);
  if (command.action !== 'add') throw new Error(`call ${index} was ${command.action}`);
  return command;
}

/** Scan a code the catalog does not know and fill the minimum, leaving the save to the test. */
async function fillMinimum(user: ReturnType<typeof userEvent.setup>, raw = CHICKPEAS_BARCODE) {
  lookupBarcode.mockResolvedValueOnce(lookupOf(raw));
  await scan(user, raw);
  await user.type(await screen.findByLabelText('Name'), 'Chickpeas');
  const location = screen.getByLabelText('Location');
  if ((location as HTMLSelectElement).value === '')
    await user.selectOptions(location, 'Kitchen Pantry');
  await user.click(screen.getByLabelText('No readable date'));
}

describe('AddPage: the page', () => {
  it('has a heading, a link back to the pantry and a focused barcode field', async () => {
    renderPage();

    expect(screen.getByRole('heading', { level: 1, name: 'Add groceries' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the pantry' })).toHaveAttribute('href', '/');
    expect(barcodeInput()).toHaveFocus();
  });

  it('offers only the three house places, starting on "Choose a place…"', async () => {
    renderPage();
    // The pantry holds stock in other places; they are not offered.
    await screen.findByText('Revision 2');

    const location = screen.getByRole('combobox', { name: 'Location' });
    const options = within(location).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      'Choose a place…',
      'Kitchen Pantry',
      'Kitchen Cupboard',
      'Basement',
    ]);
    expect(location).toHaveValue('');
  });
});

describe('AddPage: scanning', () => {
  it('looks the barcode up once on Enter, posts nothing, and clears the field but keeps focus', async () => {
    lookupBarcode.mockResolvedValue(lookupOf(CHICKPEAS_BARCODE));
    const user = renderPage();

    await user.type(barcodeInput(), `${CHICKPEAS_BARCODE}{Enter}`);

    await screen.findByLabelText('Name');
    expect(lookupBarcode).toHaveBeenCalledTimes(1);
    expect(lookupBarcode).toHaveBeenCalledWith(CHICKPEAS_BARCODE);
    expect(postOperation).not.toHaveBeenCalled();
    expect(barcodeInput()).toHaveValue('');
    expect(barcodeInput()).toHaveFocus();
  });

  it('never saves when Enter is pressed in another field', async () => {
    const user = renderPage();
    await fillMinimum(user);

    await user.type(screen.getByLabelText('Name'), '{Enter}');
    await user.click(screen.getByLabelText('Location'));
    await user.keyboard('{Enter}');
    await user.type(screen.getByLabelText('Quantity'), '{Enter}');
    await user.type(screen.getByLabelText('Lot'), '{Enter}');
    await user.type(screen.getByLabelText('Purchase date'), '{Enter}');
    await user.click(screen.getByRole('button', { name: 'Add a date' }));
    const row = screen.getByRole('group', { name: 'Date 1' });
    await user.type(within(row).getByLabelText('Year'), '{Enter}');
    await user.type(within(row).getByLabelText('Month'), '{Enter}');
    await user.type(within(row).getByLabelText('Day'), '{Enter}');

    expect(postOperation).not.toHaveBeenCalled();
  });

  it('does nothing for an empty scan', async () => {
    const user = renderPage();

    await user.type(barcodeInput(), '{Enter}');

    expect(lookupBarcode).not.toHaveBeenCalled();
  });

  it('refuses a scan while the last lookup is still running', async () => {
    let finish: (result: LookupResult) => void = () => undefined;
    lookupBarcode.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const user = renderPage();

    await scan(user, CHICKPEAS_BARCODE);
    await scan(user, OTHER_GTIN_BARCODE);

    expect(await screen.findByText('Still looking up the last barcode')).toBeInTheDocument();
    expect(lookupBarcode).toHaveBeenCalledTimes(1);
    finish(lookupOf(CHICKPEAS_BARCODE));
    expect(await screen.findByLabelText('Name')).toBeInTheDocument();
  });

  it('shows a household product by name and asks for no product details', async () => {
    const product = existing.products[0]!;
    lookupBarcode.mockResolvedValueOnce(
      lookupOf(CHICKPEAS_BARCODE, { status: 'household', product }),
    );
    const user = renderPage();
    await screen.findByText('Revision 2');

    await scan(user, CHICKPEAS_BARCODE);

    expect(await screen.findByText('Chickpeas')).toBeInTheDocument();
    expect(screen.getByText('Already in your pantry list')).toBeInTheDocument();
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Brand')).not.toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Location'), 'Kitchen Pantry');
    await user.click(screen.getByLabelText('No readable date'));
    await user.click(confirmButton());

    expect(postedAdd(0).product).toEqual({ productId: product.product_id });
  });

  it('pre-fills an editable form from a catalog suggestion and says where it came from', async () => {
    lookupBarcode.mockResolvedValueOnce(
      lookupOf(CHICKPEAS_BARCODE, { status: 'catalog', suggestion }),
    );
    const user = renderPage();

    await scan(user, CHICKPEAS_BARCODE);

    expect(await screen.findByLabelText('Name')).toHaveValue('Organic Chickpeas');
    expect(screen.getByLabelText('Brand')).toHaveValue('Green Farm');
    expect(screen.getByLabelText('Size')).toHaveValue(400);
    expect(screen.getByLabelText('Unit')).toHaveValue('g');
    expect(screen.getByText('From Open Food Facts. Check against the label.')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Location'), 'Kitchen Pantry');
    await user.click(screen.getByLabelText('No readable date'));
    await user.click(confirmButton());

    expect(postedAdd(0).product).toEqual({
      newProduct: {
        name: 'Organic Chickpeas',
        brand: 'Green Farm',
        netQuantity: 400,
        netUnit: 'g',
        barcode: CHICKPEAS_BARCODE,
        sourceType: 'product_database',
        sourceRef: 'off:036000291452',
      },
    });
  });

  it.each([
    ['not_found', 'Not found in Open Food Facts'],
    ['not_attempted', 'This code is not a standard product barcode'],
    ['unavailable', 'The product catalog could not be reached'],
  ] as const)('gives a reason and empty fields for %s', async (status, reason) => {
    lookupBarcode.mockResolvedValueOnce(lookupOf(CHICKPEAS_BARCODE, { status }));
    const user = renderPage();

    await scan(user, CHICKPEAS_BARCODE);

    expect(await screen.findByLabelText('Name')).toHaveValue('');
    expect(screen.getByText(reason)).toBeInTheDocument();

    await user.type(screen.getByLabelText('Name'), 'Chickpeas');
    await user.selectOptions(screen.getByLabelText('Location'), 'Kitchen Pantry');
    await user.click(screen.getByLabelText('No readable date'));
    await user.click(confirmButton());

    expect(postedAdd(0).product).toEqual({
      newProduct: { name: 'Chickpeas', barcode: CHICKPEAS_BARCODE, sourceType: 'manual_label' },
    });
  });

  it('treats a lookup that fails like an unavailable catalog and says why', async () => {
    lookupBarcode.mockRejectedValueOnce(new api.ApiError('network_error', 'offline'));
    const user = renderPage();

    await scan(user, CHICKPEAS_BARCODE);

    expect(await screen.findByLabelText('Name')).toHaveValue('');
    expect(screen.getByText('The product catalog could not be reached')).toBeInTheDocument();
    expect(screen.getByText(messageFor('network_error'))).toBeInTheDocument();
  });

  it('fills the dates and lot a barcode carries; the dates are read-only but removable', async () => {
    const raw = 'https://id.example.com/01/00036000291452/10/ABC?17=270630';
    lookupBarcode.mockResolvedValueOnce(lookupOf(raw));
    const user = renderPage();

    await scan(user, raw);

    const row = await screen.findByRole('group', { name: 'Date 1' });
    expect(within(row).getByText('Use by / expiry 30 Jun 2027')).toBeInTheDocument();
    expect(within(row).getByText('Read from the barcode')).toBeInTheDocument();
    expect(within(row).queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Lot')).toHaveValue('ABC');
    expect(screen.queryByText('Check the lot against the label')).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Name'), 'Chickpeas');
    await user.selectOptions(screen.getByLabelText('Location'), 'Kitchen Pantry');
    await user.click(confirmButton());

    expect(postedAdd(0)).toMatchObject({
      manufacturerLot: 'ABC',
      dates: [
        {
          dateKind: 'use_by_or_expiry',
          precision: 'day',
          normalizedDate: '2027-06-30',
          rawEncodedValue: '270630',
          sourceType: 'barcode',
        },
      ],
      scans: [raw],
    });
    expect(
      await screen.findByText('Saved: 1 x Chickpeas, Use by / expiry 30 Jun 2027'),
    ).toBeVisible();
  });

  it('lets the person remove a date that came from the barcode', async () => {
    const raw = 'https://id.example.com/01/00036000291452?17=270630';
    lookupBarcode.mockResolvedValueOnce(lookupOf(raw));
    const user = renderPage();
    await scan(user, raw);

    await user.click(await screen.findByRole('button', { name: 'Remove date 1' }));
    await user.type(screen.getByLabelText('Name'), 'Chickpeas');
    await user.selectOptions(screen.getByLabelText('Location'), 'Kitchen Pantry');
    await user.click(confirmButton());

    expect(screen.getByText('Add a printed date or tick No readable date')).toBeInTheDocument();
    expect(postOperation).not.toHaveBeenCalled();
  });

  it('pre-fills an ambiguous lot and asks the person to check it', async () => {
    // The lot runs to the end of the text with no separator, so where it stops is a guess.
    const raw = '01000360002914521727063010ABC123';
    lookupBarcode.mockResolvedValueOnce(lookupOf(raw));
    const user = renderPage();

    await scan(user, raw);

    expect(await screen.findByLabelText('Lot')).toHaveValue('ABC123');
    expect(screen.getByText('Check the lot against the label')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Lot'), 'X');
    expect(screen.queryByText('Check the lot against the label')).not.toBeInTheDocument();
  });
});

describe('AddPage: more barcodes on one item', () => {
  it('attaches a second scan, such as a URL, to the saved scans', async () => {
    const user = renderPage();
    await fillMinimum(user);

    await scan(user, URL_SCAN);
    expect(await screen.findByText('Second barcode attached')).toBeInTheDocument();
    await user.click(confirmButton());

    expect(lookupBarcode).toHaveBeenCalledTimes(1);
    expect(postedAdd(0).scans).toEqual([CHICKPEAS_BARCODE, URL_SCAN]);
  });

  it('warns about a different product barcode and changes nothing', async () => {
    const user = renderPage();
    await fillMinimum(user);

    await scan(user, OTHER_GTIN_BARCODE);
    expect(await screen.findByText('Finish or clear this item first')).toBeInTheDocument();
    expect(screen.queryByText('Second barcode attached')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Chickpeas');
    await user.click(confirmButton());

    expect(postedAdd(0).scans).toEqual([CHICKPEAS_BARCODE]);
  });

  it('allows four scans and refuses a fifth', async () => {
    const user = renderPage();
    await fillMinimum(user);

    await scan(user, `${URL_SCAN}/2`);
    await scan(user, `${URL_SCAN}/3`);
    await scan(user, `${URL_SCAN}/4`);
    await screen.findAllByText('Second barcode attached');
    await scan(user, `${URL_SCAN}/5`);
    expect(
      await screen.findByText('No more barcodes can be attached to this item'),
    ).toBeInTheDocument();
    await user.click(confirmButton());

    expect(postedAdd(0).scans).toHaveLength(4);
    expect(postedAdd(0).scans).not.toContain(`${URL_SCAN}/5`);
  });
});

describe('AddPage: checking before saving', () => {
  it('shows a required message and posts nothing when the name is empty', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await user.clear(screen.getByLabelText('Name'));

    await user.click(confirmButton());

    expect(screen.getByText('Name is required')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(postOperation).not.toHaveBeenCalled();
  });

  it('blocks Confirm with no dates unless No readable date is ticked', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await user.click(screen.getByLabelText('No readable date'));

    await user.click(confirmButton());

    expect(screen.getByText('Add a printed date or tick No readable date')).toBeInTheDocument();
    expect(postOperation).not.toHaveBeenCalled();

    await user.click(screen.getByLabelText('No readable date'));
    await user.click(confirmButton());
    expect(postOperation).toHaveBeenCalledTimes(1);
  });

  it('shows the schema message under the quantity', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await user.clear(screen.getByLabelText('Quantity'));
    await user.type(screen.getByLabelText('Quantity'), '0');

    await user.click(confirmButton());

    expect(screen.getByText('Quantity must be a whole number from 1 to 999')).toBeInTheDocument();
    expect(postOperation).not.toHaveBeenCalled();
  });

  it('requires a place to be chosen', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await user.selectOptions(screen.getByLabelText('Location'), '');

    await user.click(confirmButton());

    expect(screen.getByText('Choose a place')).toBeInTheDocument();
    expect(screen.getByLabelText('Location')).toHaveAttribute('aria-invalid', 'true');
    expect(postOperation).not.toHaveBeenCalled();
  });

  it('sends the chosen place as it is named', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await user.selectOptions(screen.getByLabelText('Location'), 'Kitchen Cupboard');

    await user.click(confirmButton());

    await vi.waitFor(() => expect(postOperation).toHaveBeenCalledTimes(1));
    expect(postedAdd(0).location).toBe('Kitchen Cupboard');
  });

  it('shows a calendar problem under the date row it belongs to', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await user.click(screen.getByLabelText('No readable date'));
    await user.click(screen.getByRole('button', { name: 'Add a date' }));

    await user.click(confirmButton());

    const row = screen.getByRole('group', { name: 'Date 1' });
    expect(within(row).getByText('For a day date, write it like 2027-06-30')).toBeInTheDocument();
    expect(postOperation).not.toHaveBeenCalled();
  });

  it('sends the printed dates it was given, as manual dates', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await user.click(screen.getByLabelText('No readable date'));
    await user.click(screen.getByRole('button', { name: 'Add a date' }));
    const row = screen.getByRole('group', { name: 'Date 1' });
    await user.selectOptions(within(row).getByLabelText('Precision'), 'month');
    await user.type(within(row).getByLabelText('Year'), '2027');
    await user.type(within(row).getByLabelText('Month'), '6');

    await user.click(confirmButton());

    expect(postedAdd(0).dates).toEqual([
      {
        dateKind: 'best_before',
        precision: 'month',
        normalizedDate: '2027-06',
        sourceType: 'manual_label',
      },
    ]);
  });
});

describe('AddPage: purchase date and mode', () => {
  it('leaves the purchase date out of the command when it is blank', async () => {
    const user = renderPage();
    await fillMinimum(user);

    await user.click(confirmButton());

    expect(postedAdd(0)).not.toHaveProperty('purchaseDate');
    expect(postedAdd(0).mode).toBe('purchase');
  });

  it('sends the purchase date when there is one', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await user.type(screen.getByLabelText('Purchase date'), '2026-12-01');

    await user.click(confirmButton());

    expect(postedAdd(0).purchaseDate).toBe('2026-12-01');
  });

  it('hides the purchase date for an initial count and does not send it', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await user.type(screen.getByLabelText('Purchase date'), '2026-12-01');
    await user.click(screen.getByRole('radio', { name: 'Initial pantry count' }));

    expect(screen.queryByLabelText('Purchase date')).not.toBeInTheDocument();
    await user.click(confirmButton());

    expect(postedAdd(0).mode).toBe('initial_count');
    expect(postedAdd(0)).not.toHaveProperty('purchaseDate');
  });
});

describe('AddPage: saving', () => {
  it('reuses the operation id when a failed save is tried again, and keeps the fields', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('store_unavailable', 'disk'));
    const user = renderPage();
    await fillMinimum(user);

    await user.click(confirmButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(messageFor('store_unavailable'));
    expect(screen.getByLabelText('Name')).toHaveValue('Chickpeas');
    expect(confirmButton()).toBeEnabled();

    await user.click(confirmButton());

    expect(postOperation).toHaveBeenCalledTimes(2);
    expect(posted(0).operationId).toBe(uuid(1));
    expect(posted(1).operationId).toBe(uuid(1));
    expect(await screen.findByText(/^Saved:/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows our own sentence for an unknown error code', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('something_new', '<b>raw</b>'));
    const user = renderPage();
    await fillMinimum(user);

    await user.click(confirmButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(messageFor('something_new'));
    expect(screen.queryByText('raw')).not.toBeInTheDocument();
  });

  it('posts once when Confirm is double clicked', async () => {
    let finish: (value: Awaited<ReturnType<typeof api.postOperation>>) => void = () => undefined;
    postOperation.mockReset().mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const user = renderPage();
    await fillMinimum(user);

    await user.dblClick(confirmButton());

    expect(postOperation).toHaveBeenCalledTimes(1);
    expect(confirmButton()).toBeDisabled();
    finish({ operationId: uuid(1), replayed: false, snapshot: afterSave });
    expect(await screen.findByText(/^Saved:/)).toBeInTheDocument();
  });

  it('says what was saved, applies the new pantry and clears the item but keeps mode and location', async () => {
    const user = renderPage();
    lookupBarcode.mockResolvedValueOnce(lookupOf(CHICKPEAS_BARCODE));
    await scan(user, CHICKPEAS_BARCODE);
    await user.type(await screen.findByLabelText('Name'), 'Chickpeas');
    await user.selectOptions(screen.getByLabelText('Location'), 'Basement');
    await user.click(screen.getByRole('radio', { name: 'Initial pantry count' }));
    await user.clear(screen.getByLabelText('Quantity'));
    await user.type(screen.getByLabelText('Quantity'), '3');
    await user.click(screen.getByRole('button', { name: 'Add a date' }));
    const row = screen.getByRole('group', { name: 'Date 1' });
    await user.selectOptions(within(row).getByLabelText('Precision'), 'month');
    await user.type(within(row).getByLabelText('Year'), '2027');
    await user.type(within(row).getByLabelText('Month'), '6');

    await user.click(confirmButton());

    expect(await screen.findByText('Saved: 3 x Chickpeas, Best before Jun 2027')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled();
    expect(screen.getByText(`Revision ${afterSave.revision}`)).toBeInTheDocument();
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Location')).toHaveValue('Basement');
    expect(screen.getByRole('radio', { name: 'Initial pantry count' })).toBeChecked();
    expect(barcodeInput()).toHaveFocus();
  });

  it('says no date was recorded when the box was ticked', async () => {
    const user = renderPage();
    await fillMinimum(user);

    await user.click(confirmButton());

    expect(await screen.findByText('Saved: 1 x Chickpeas, no date recorded')).toBeVisible();
  });

  it('uses a new operation id for the next item', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await user.click(confirmButton());
    await screen.findByText(/^Saved:/);

    await fillMinimum(user);
    await user.click(confirmButton());

    await vi.waitFor(() => expect(postOperation).toHaveBeenCalledTimes(2));
    expect(posted(0).operationId).toBe(uuid(1));
    expect(posted(1).operationId).toBe(uuid(2));
    expect(posted(1).operationId).not.toBe(posted(0).operationId);
  });

  it('starts the next item clean, with no scans left over', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await scan(user, URL_SCAN);
    await user.click(confirmButton());
    await screen.findByText(/^Saved:/);

    await fillMinimum(user, OTHER_GTIN_BARCODE);
    await user.click(confirmButton());

    await vi.waitFor(() => expect(postOperation).toHaveBeenCalledTimes(2));
    expect(postedAdd(1).scans).toEqual([OTHER_GTIN_BARCODE]);
  });
});

describe('AddPage: undo', () => {
  async function saveOne(user: ReturnType<typeof userEvent.setup>) {
    await fillMinimum(user);
    await user.click(confirmButton());
    await screen.findByText(/^Saved:/);
  }

  it('undoes the saved change with a new operation id, then says Undone', async () => {
    const afterUndo = snapshotFrom([]);
    const user = renderPage();
    await saveOne(user);
    postOperation.mockResolvedValueOnce({
      operationId: uuid(2),
      replayed: false,
      snapshot: afterUndo,
    });

    await user.click(screen.getByRole('button', { name: 'Undo' }));

    expect(await screen.findByText('Undone')).toBeInTheDocument();
    expect(posted(1)).toEqual({
      action: 'undo',
      operationId: uuid(2),
      targetOperationId: uuid(1),
    });
    expect(screen.getByText(`Revision ${afterUndo.revision}`)).toBeInTheDocument();
    expect(screen.queryByText(/^Saved:/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('keeps Undo and shows the reason when it fails, and retries with the same id', async () => {
    const user = renderPage();
    await saveOne(user);
    postOperation.mockRejectedValueOnce(new api.ApiError('not_undoable', 'x'));

    await user.click(screen.getByRole('button', { name: 'Undo' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(messageFor('not_undoable'));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled();
    expect(screen.getByText(/^Saved:/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Undo' }));

    expect(posted(1).operationId).toBe(posted(2).operationId);
    expect(await screen.findByText('Undone')).toBeInTheDocument();
  });

  it('posts one undo when Undo is double clicked', async () => {
    const user = renderPage();
    await saveOne(user);
    let finish: (value: Awaited<ReturnType<typeof api.postOperation>>) => void = () => undefined;
    postOperation.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

    await user.dblClick(screen.getByRole('button', { name: 'Undo' }));

    expect(postOperation).toHaveBeenCalledTimes(2);
    finish({ operationId: uuid(2), replayed: false, snapshot: afterSave });
    expect(await screen.findByText('Undone')).toBeInTheDocument();
  });
});

describe('AddPage: clear item', () => {
  it('resets the item but keeps mode and location, and the next item gets a new id', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await scan(user, URL_SCAN);
    await user.click(screen.getByRole('radio', { name: 'Initial pantry count' }));

    await user.click(screen.getByRole('button', { name: 'Clear item' }));

    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Location')).toHaveValue('Kitchen Pantry');
    expect(screen.getByRole('radio', { name: 'Initial pantry count' })).toBeChecked();
    expect(barcodeInput()).toHaveFocus();

    await fillMinimum(user, OTHER_GTIN_BARCODE);
    await user.click(confirmButton());

    await vi.waitFor(() => expect(postOperation).toHaveBeenCalledTimes(1));
    expect(postedAdd(0).operationId).toBe(uuid(2));
    expect(postedAdd(0).scans).toEqual([OTHER_GTIN_BARCODE]);
  });
});

describe('AddPage: an item without a barcode', () => {
  const startManual = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: 'Add an item without a barcode' }));

  it('adds an item by name only, with no barcode and no scans', async () => {
    const user = renderPage();

    await startManual(user);
    await user.type(await screen.findByLabelText('Name'), 'Loose carrots');
    await user.selectOptions(screen.getByLabelText('Location'), 'Kitchen Cupboard');
    await user.click(screen.getByLabelText('No readable date'));
    await user.click(confirmButton());

    expect(lookupBarcode).not.toHaveBeenCalled();
    expect(postedAdd(0)).toMatchObject({
      operationId: uuid(1),
      product: { newProduct: { name: 'Loose carrots', sourceType: 'manual_label' } },
      scans: [],
    });
    expect(postedAdd(0).product).not.toHaveProperty('newProduct.barcode');
    expect(await screen.findByText('Saved: 1 x Loose carrots, no date recorded')).toBeVisible();
  });

  it('starts the entry with empty product fields and no lookup', async () => {
    const user = renderPage();

    await startManual(user);

    expect(screen.getByLabelText('Name')).toHaveValue('');
    expect(screen.getByLabelText('Name')).toHaveFocus();
    expect(lookupBarcode).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Add an item without a barcode' })).toBeDisabled();
  });

  it('attaches a scan as the first scan and sets the barcode, without a lookup or losing typing', async () => {
    const user = renderPage();
    await startManual(user);
    await user.type(await screen.findByLabelText('Name'), 'Oat milk');
    await user.selectOptions(screen.getByLabelText('Location'), 'Kitchen Pantry');
    await user.click(screen.getByLabelText('No readable date'));

    await scan(user, CHICKPEAS_BARCODE);

    expect(await screen.findByText('Barcode attached')).toBeInTheDocument();
    expect(lookupBarcode).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Name')).toHaveValue('Oat milk');
    await user.click(confirmButton());

    expect(postedAdd(0).product).toEqual({
      newProduct: { name: 'Oat milk', barcode: CHICKPEAS_BARCODE, sourceType: 'manual_label' },
    });
    expect(postedAdd(0).scans).toEqual([CHICKPEAS_BARCODE]);
  });

  it('still refuses a different product code after the first scan', async () => {
    const user = renderPage();
    await startManual(user);
    await scan(user, CHICKPEAS_BARCODE);

    await scan(user, OTHER_GTIN_BARCODE);

    expect(await screen.findByText('Finish or clear this item first')).toBeInTheDocument();
  });

  it('uses a new operation id for the next item after Clear item', async () => {
    const user = renderPage();
    await startManual(user);
    await user.click(screen.getByRole('button', { name: 'Clear item' }));

    await startManual(user);
    await user.type(await screen.findByLabelText('Name'), 'Loose carrots');
    await user.selectOptions(screen.getByLabelText('Location'), 'Kitchen Cupboard');
    await user.click(screen.getByLabelText('No readable date'));
    await user.click(confirmButton());

    await vi.waitFor(() => expect(postOperation).toHaveBeenCalledTimes(1));
    expect(posted(0).operationId).toBe(uuid(2));
  });
});

describe('AddPage: retrying after edits', () => {
  it('keeps the same operation id even when the fields were edited after a failure', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('network_error', 'offline'));
    const user = renderPage();
    await fillMinimum(user);
    await user.click(confirmButton());
    await screen.findByRole('alert');

    await user.type(screen.getByLabelText('Name'), ' tinned');
    await user.click(confirmButton());

    await vi.waitFor(() => expect(postOperation).toHaveBeenCalledTimes(2));
    expect(posted(1).operationId).toBe(posted(0).operationId);
    expect(postedAdd(1).product).toMatchObject({ newProduct: { name: 'Chickpeas tinned' } });
  });

  it('warns that an item may already be saved when the server reports a reused id', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('operation_id_reused', 'x'));
    const user = renderPage();
    await fillMinimum(user);

    await user.click(confirmButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This may already have been saved. The pantry has been refreshed: check it before trying again.',
    );
  });

  it.each(['operation_id_reused', 'network_error', 'unexpected_response', 'store_unavailable'])(
    'loads the pantry again after a save fails with %s, so the person sees the truth',
    async (code) => {
      postOperation.mockRejectedValueOnce(new api.ApiError(code, 'x'));
      const user = renderPage();
      await fillMinimum(user);
      await vi.waitFor(() => expect(getPantry).toHaveBeenCalledTimes(1));

      await user.click(confirmButton());

      await screen.findByRole('alert');
      await vi.waitFor(() => expect(getPantry).toHaveBeenCalledTimes(2));
    },
  );

  it('does not reload the pantry when the failure is certain, such as an invalid request', async () => {
    postOperation.mockRejectedValueOnce(new api.ApiError('invalid_request', 'x'));
    const user = renderPage();
    await fillMinimum(user);
    await vi.waitFor(() => expect(getPantry).toHaveBeenCalledTimes(1));

    await user.click(confirmButton());

    await screen.findByRole('alert');
    expect(getPantry).toHaveBeenCalledTimes(1);
  });
});

describe('AddPage: No readable date', () => {
  it('is hidden and unticked once a date row exists, and the posted command has the row', async () => {
    const user = renderPage();
    await fillMinimum(user);
    expect(screen.getByLabelText('No readable date')).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Add a date' }));

    expect(screen.queryByLabelText('No readable date')).not.toBeInTheDocument();
    const row = screen.getByRole('group', { name: 'Date 1' });
    await user.selectOptions(within(row).getByLabelText('Precision'), 'year');
    await user.type(within(row).getByLabelText('Year'), '2028');
    await user.click(confirmButton());

    expect(postedAdd(0).dates).toEqual([
      {
        dateKind: 'best_before',
        precision: 'year',
        normalizedDate: '2028',
        sourceType: 'manual_label',
      },
    ]);
  });

  it('comes back unticked when the last date row is removed', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await user.click(screen.getByRole('button', { name: 'Add a date' }));

    await user.click(screen.getByRole('button', { name: 'Remove date 1' }));

    expect(screen.getByLabelText('No readable date')).not.toBeChecked();
    await user.click(confirmButton());
    expect(screen.getByText('Add a printed date or tick No readable date')).toBeInTheDocument();
    expect(postOperation).not.toHaveBeenCalled();
  });
});

describe('AddPage: a scanner right after choosing a place', () => {
  // Choosing a place by mouse or tap leaves focus on the Location dropdown, and the place stays
  // for item after item, so the next scan often arrives there. It must reach the barcode field.
  it('looks up a scan typed while the Location dropdown has focus', async () => {
    lookupBarcode.mockResolvedValueOnce(lookupOf(CHICKPEAS_BARCODE));
    const user = renderPage();
    const location = screen.getByLabelText('Location');
    await user.selectOptions(location, 'Kitchen Pantry');
    location.focus();

    await user.keyboard(`${CHICKPEAS_BARCODE}{Enter}`);

    expect(lookupBarcode).toHaveBeenCalledWith(CHICKPEAS_BARCODE);
    expect(await screen.findByLabelText('Name')).toBeInTheDocument();
    expect(barcodeInput()).toHaveFocus();
  });

  it('does not let a scan that starts with a letter change the chosen place', async () => {
    lookupBarcode.mockResolvedValueOnce(lookupOf('Basement-shelf-code'));
    const user = renderPage();
    const location = screen.getByLabelText('Location');
    await user.selectOptions(location, 'Kitchen Cupboard');
    location.focus();

    await user.keyboard('Basement-shelf-code{Enter}');

    expect(lookupBarcode).toHaveBeenCalledWith('Basement-shelf-code');
    expect(await screen.findByLabelText('Name')).toBeInTheDocument();
    expect(location).toHaveValue('Kitchen Cupboard');
  });

  it('still lets a keyboard user change the place with the arrow keys', async () => {
    const user = renderPage();
    const location = screen.getByLabelText('Location');
    location.focus();

    await user.keyboard('{ArrowDown}');

    expect(location).toHaveFocus();
  });
});

describe('AddPage: a scanner while a button has focus', () => {
  // A scanner types the digits and then presses Enter. If a button holds focus, the digits must
  // reach the barcode field and the Enter must not press the button.
  async function failedSave(user: ReturnType<typeof userEvent.setup>) {
    postOperation.mockRejectedValueOnce(new api.ApiError('network_error', 'offline'));
    await fillMinimum(user);
    await user.click(confirmButton());
    await screen.findByRole('alert');
  }

  it('puts the cursor back in the barcode field after a failed save', async () => {
    const user = renderPage();

    await failedSave(user);

    expect(barcodeInput()).toHaveFocus();
  });

  it('puts the cursor back in the barcode field after a failed check', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await user.clear(screen.getByLabelText('Name'));

    await user.click(confirmButton());

    expect(screen.getByText('Name is required')).toBeInTheDocument();
    expect(barcodeInput()).toHaveFocus();
  });

  it('does not save again when a scan follows a failed save with Confirm focused', async () => {
    const user = renderPage();
    await failedSave(user);
    confirmButton().focus();

    await user.keyboard(`${URL_SCAN}{Enter}`);

    expect(postOperation).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Second barcode attached')).toBeInTheDocument();
    expect(barcodeInput()).toHaveFocus();
    await user.click(confirmButton());
    expect(postedAdd(1).scans).toEqual([CHICKPEAS_BARCODE, URL_SCAN]);
  });

  it('does not clear the item when a scan arrives with Clear item focused', async () => {
    const user = renderPage();
    await fillMinimum(user);
    screen.getByRole('button', { name: 'Clear item' }).focus();

    await user.keyboard(`${URL_SCAN}{Enter}`);

    expect(await screen.findByText('Second barcode attached')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Chickpeas');
  });

  it('does not send the undo again when a scan arrives with Undo focused', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await user.click(confirmButton());
    await screen.findByText(/^Saved:/);
    postOperation.mockRejectedValueOnce(new api.ApiError('not_undoable', 'x'));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await screen.findByRole('alert');
    lookupBarcode.mockResolvedValueOnce(lookupOf(OTHER_GTIN_BARCODE));
    screen.getByRole('button', { name: 'Undo' }).focus();

    await user.keyboard(`${OTHER_GTIN_BARCODE}{Enter}`);

    expect(postOperation).toHaveBeenCalledTimes(2);
    expect(lookupBarcode).toHaveBeenCalledWith(OTHER_GTIN_BARCODE);
    expect(await screen.findByLabelText('Name')).toBeInTheDocument();
  });

  it('does not add or remove date rows when a scan arrives with those buttons focused', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await user.click(screen.getByRole('button', { name: 'Add a date' }));
    screen.getByRole('button', { name: 'Add a date' }).focus();

    await user.keyboard(`${URL_SCAN}{Enter}`);
    expect(screen.queryByRole('group', { name: 'Date 2' })).not.toBeInTheDocument();

    screen.getByRole('button', { name: 'Remove date 1' }).focus();
    await user.keyboard(`${URL_SCAN}/2{Enter}`);
    expect(screen.getByRole('group', { name: 'Date 1' })).toBeInTheDocument();
  });

  it('still lets a keyboard user press a focused button with Space', async () => {
    const user = renderPage();
    await fillMinimum(user);
    screen.getByRole('button', { name: 'Clear item' }).focus();

    await user.keyboard(' ');

    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
  });

  it('refuses a scan while a save is running instead of losing it', async () => {
    let finish: (value: Awaited<ReturnType<typeof api.postOperation>>) => void = () => undefined;
    postOperation.mockReset().mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const user = renderPage();
    await fillMinimum(user);
    await user.click(confirmButton());

    await scan(user, URL_SCAN);

    expect(await screen.findByText('Saving, scan again in a moment')).toBeInTheDocument();
    finish({ operationId: uuid(1), replayed: false, snapshot: afterSave });
    expect(await screen.findByText(/^Saved:/)).toBeInTheDocument();
    expect(screen.queryByText('Saving, scan again in a moment')).not.toBeInTheDocument();
    expect(postedAdd(0).scans).toEqual([CHICKPEAS_BARCODE]);
  });
});

describe('AddPage: the camera', () => {
  const startCamera = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: 'Scan with camera' }));

  it('opens the reader above the barcode field, and Stop camera closes it', async () => {
    const user = renderPage();
    expect(screen.queryByRole('region', { name: 'Camera' })).not.toBeInTheDocument();

    await startCamera(user);

    const camera = screen.getByRole('region', { name: 'Camera' });
    expect(camera.compareDocumentPosition(barcodeInput())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByRole('button', { name: 'Scan with camera' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Stop camera' }));

    expect(screen.queryByRole('region', { name: 'Camera' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Scan with camera' })).toBeInTheDocument();
  });

  it('looks up a camera code like a typed one and saves it as a camera_builtin scan', async () => {
    lookupBarcode.mockResolvedValue(lookupOf(CHICKPEAS_BARCODE));
    const user = renderPage();
    await startCamera(user);

    await user.click(screen.getByRole('button', { name: 'Read chickpeas' }));

    await user.type(await screen.findByLabelText('Name'), 'Chickpeas');
    expect(lookupBarcode).toHaveBeenCalledWith(CHICKPEAS_BARCODE);
    await user.selectOptions(screen.getByLabelText('Location'), 'Kitchen Pantry');
    await user.click(screen.getByLabelText('No readable date'));
    await user.click(confirmButton());

    expect(postedAdd(0)).toMatchObject({
      scans: [CHICKPEAS_BARCODE],
      scanProfile: 'camera_builtin',
    });
  });

  it('saves a typed code as a keyboard scan', async () => {
    const user = renderPage();
    await fillMinimum(user);
    await user.click(confirmButton());

    expect(postedAdd(0)).toMatchObject({ scanProfile: 'keyboard' });
  });

  it('saves no scan profile for an item with no barcode', async () => {
    const user = renderPage();
    await user.click(screen.getByRole('button', { name: 'Add an item without a barcode' }));
    await user.type(await screen.findByLabelText('Name'), 'Loose carrots');
    await user.selectOptions(screen.getByLabelText('Location'), 'Kitchen Cupboard');
    await user.click(screen.getByLabelText('No readable date'));
    await user.click(confirmButton());

    expect(postedAdd(0)).not.toHaveProperty('scanProfile');
  });

  it('pauses the reader while an item is open and resumes after Confirm', async () => {
    const user = renderPage();
    await startCamera(user);
    expect(screen.getByText('Reader listening')).toBeInTheDocument();
    lookupBarcode.mockResolvedValue(lookupOf(CHICKPEAS_BARCODE));

    await user.click(screen.getByRole('button', { name: 'Read chickpeas' }));
    await user.type(await screen.findByLabelText('Name'), 'Chickpeas');
    expect(screen.getByText('Reader paused')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Location'), 'Kitchen Pantry');
    await user.click(screen.getByLabelText('No readable date'));
    await user.click(confirmButton());

    expect(await screen.findByText(/^Saved:/)).toBeInTheDocument();
    expect(screen.getByText('Reader listening')).toBeInTheDocument();
  });

  it('resumes the reader after Clear item', async () => {
    const user = renderPage();
    await startCamera(user);
    lookupBarcode.mockResolvedValue(lookupOf(CHICKPEAS_BARCODE));
    await user.click(screen.getByRole('button', { name: 'Read chickpeas' }));
    await screen.findByLabelText('Name');
    expect(screen.getByText('Reader paused')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear item' }));

    expect(screen.getByText('Reader listening')).toBeInTheDocument();
  });

  it('keeps the first scan profile when more codes are filed under the item', async () => {
    lookupBarcode.mockResolvedValue(lookupOf(CHICKPEAS_BARCODE));
    const user = renderPage();
    await startCamera(user);
    await user.click(screen.getByRole('button', { name: 'Read chickpeas' }));
    await user.type(await screen.findByLabelText('Name'), 'Chickpeas');
    await scan(user, URL_SCAN);
    await user.selectOptions(screen.getByLabelText('Location'), 'Kitchen Pantry');
    await user.click(screen.getByLabelText('No readable date'));
    await user.click(confirmButton());

    expect(postedAdd(0)).toMatchObject({
      scans: [CHICKPEAS_BARCODE, URL_SCAN],
      scanProfile: 'camera_builtin',
    });
  });

  it('leaves the choice of reader to the camera component by default', async () => {
    const user = renderPage('/add');
    await startCamera(user);
    expect(screen.getByText('Own reader')).toBeInTheDocument();
  });

  it('passes forceLibrary to the reader for ?reader=library', async () => {
    const user = renderPage('/add?reader=library');
    await startCamera(user);
    expect(screen.getByText('Library forced')).toBeInTheDocument();
  });
});
