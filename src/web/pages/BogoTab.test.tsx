import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markItem, removeItem, type BogoAd } from '../../domain/bogo';
import { addCommand, prd } from '../../domain/test-helpers';
import type { BogoState } from '../../server/bogo-routes';
import type { PantrySnapshot } from '../../server/service';
import { bogoAd, bogoState, marked, matched } from '../bogo/test-bogo';
import { messageFor } from '../messages';
import { jsonResponse, snapshotFrom } from '../test-snapshot';
import { PantryProvider } from '../usePantry';
import { BogoTab } from './BogoTab';
import { PantryLayout } from './PantryLayout';

// The page encoder needs a canvas, which jsdom does not have; the upload tests give it a stand-in.
vi.mock('../bogo/pageImage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../bogo/pageImage')>()),
  toJpeg: vi.fn(() => Promise.resolve(new Blob(['jpeg'], { type: 'image/jpeg' }))),
}));

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const hummus = { newProduct: { name: 'Publix Hummus' } };
const chips = { newProduct: { name: "Lay's Classic Potato Chips" } };

/** Two hummus and one bag of chips in the pantry, on a day inside the ad's week (Dec 9 to 15). */
function pantryOn(today = '2026-12-10'): PantrySnapshot {
  return snapshotFrom(
    [
      addCommand(1, { product: hummus, quantity: 2 }),
      addCommand(2, { product: chips, quantity: 1 }),
    ],
    today,
  );
}

/** The hummus and the baguette in two groups, plus a snack that is not in the pantry. */
function threeItems(): BogoAd {
  return bogoAd([
    { name: 'Publix Hummus', details: '10-oz cont.', savings: 'BOGO', group: 'Deli' },
    { name: 'Baguette', group: 'Bakery' },
    { name: 'Olive Tapenade', group: 'Deli' },
  ]);
}

/**
 * A fake server: the pantry and the ad are answered as given; a change to an item is applied with
 * the same domain functions the real server uses, unless `refuse` says to answer with an error.
 */
function serve(options: { state: BogoState; pantry?: PantrySnapshot; refuse?: () => Response }) {
  let state = options.state;
  const posts: Array<{ url: string; body: unknown }> = [];
  fetchMock.mockImplementation((input, init) => {
    const url = String(input);
    if (url === '/api/pantry') return Promise.resolve(jsonResponse(options.pantry ?? pantryOn()));
    if (url === '/api/bogo') return Promise.resolve(jsonResponse(state));

    const body = JSON.parse(String(init?.body)) as {
      adId: string;
      toBuy?: boolean;
      bought?: boolean;
    };
    posts.push({ url, body });
    if (options.refuse) return Promise.resolve(options.refuse());
    const itemId = url.split('/')[4] ?? '';
    const { adId, ...change } = body;
    void adId;
    if (state.ad === null) throw new Error('no ad to change');
    state = {
      ...state,
      ad: url.endsWith('/remove')
        ? removeItem(state.ad, itemId)
        : markItem(state.ad, itemId, change, '2026-12-10T12:00:00.000Z'),
    };
    return Promise.resolve(jsonResponse(state));
  });
  return {
    posts,
    /** What the server holds from now on, for a test that changes the ad behind the page's back. */
    replace(next: BogoState) {
      state = next;
    },
  };
}

function renderTab() {
  return render(
    <PantryProvider>
      <MemoryRouter initialEntries={['/bogo']}>
        <Routes>
          <Route element={<PantryLayout />}>
            <Route path="bogo" element={<BogoTab />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </PantryProvider>,
  );
}

/** The row of an item in its group (the To buy list shows the same name, so look in the details). */
function rowOf(name: string): HTMLElement {
  const inGroup = screen.getAllByText(name).find((element) => element.closest('details'));
  const row = inGroup?.closest('li');
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

const toBuyList = () => within(screen.getByRole('region', { name: /^To buy/ }));

const EMPTY_LINE =
  "No weekly ad yet. Upload this week's Publix ad as a PDF or as photos, and its buy-one-get-one-free deals will be listed here.";

describe('BogoTab: no ad, uploads on or off', () => {
  it('shows the empty line and the upload button when there is no ad', async () => {
    serve({ state: bogoState(null) });
    renderTab();

    expect(await screen.findByText(EMPTY_LINE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload weekly ad' })).toBeEnabled();
  });

  it('shows "Uploading an ad is not available here." and no button when uploads are off, and still shows a saved ad', async () => {
    serve({ state: bogoState(threeItems(), 'off') });
    renderTab();

    expect(await screen.findByText('Uploading an ad is not available here.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upload weekly ad' })).not.toBeInTheDocument();
    expect(screen.queryByText(EMPTY_LINE)).not.toBeInTheDocument();
    expect(screen.getByText('Baguette')).toBeInTheDocument();
  });

  it('says only that uploads are not available when they are off and there is no ad', async () => {
    serve({ state: bogoState(null, 'off') });
    renderTab();

    expect(await screen.findByText('Uploading an ad is not available here.')).toBeInTheDocument();
    expect(screen.queryByText(EMPTY_LINE)).not.toBeInTheDocument();
  });

  it('says what went wrong, with a Retry button, when the ad cannot be loaded', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation((input) => {
      if (String(input) === '/api/pantry') return Promise.resolve(jsonResponse(pantryOn()));
      return Promise.resolve(
        jsonResponse({ error: { code: 'internal_error', message: 'x' } }, 500),
      );
    });
    renderTab();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(messageFor('internal_error'));

    serve({ state: bogoState(null) });
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText(EMPTY_LINE)).toBeInTheDocument();
  });
});

describe('BogoTab: the cycle line', () => {
  it('shows the sale days and the store, with no extra line while the ad is on', async () => {
    serve({ state: bogoState(threeItems()) });
    renderTab();

    expect(await screen.findByText('Dec 9 – Dec 15 · Coweta Crossroads')).toBeInTheDocument();
    expect(screen.queryByText(/This ad ended/)).not.toBeInTheDocument();
    expect(screen.queryByText(/This ad starts/)).not.toBeInTheDocument();
  });

  it('says when the ad ended', async () => {
    serve({ state: bogoState(threeItems()), pantry: pantryOn('2026-12-16') });
    renderTab();

    expect(await screen.findByText('This ad ended on Dec 15.')).toBeInTheDocument();
  });

  it('says when the ad starts', async () => {
    serve({ state: bogoState(threeItems()), pantry: pantryOn('2026-12-08') });
    renderTab();

    expect(await screen.findByText('This ad starts on Dec 9.')).toBeInTheDocument();
  });
});

describe('BogoTab: the Publix weekly ad', () => {
  it("links to Publix's weekly ad in a new tab and says how to save it as a PDF", async () => {
    serve({ state: bogoState(threeItems()) });
    renderTab();

    const link = await screen.findByRole('link', { name: 'Open the Publix weekly ad' });
    expect(link).toHaveAttribute(
      'href',
      'https://www.publix.com/savings/weekly-ad?promotionType=1&isSneakPeek=false&langId=1',
    );
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(
      screen.getByText(
        'Save it as a PDF from the print screen (Ctrl+P on a computer; Share, then Print on a phone), then upload it here.',
      ),
    ).toBeInTheDocument();
  });

  it('shows no link when uploads are off', async () => {
    serve({ state: { ...bogoState(threeItems()), uploads: 'off' } });
    renderTab();

    expect(await screen.findByText('Uploading an ad is not available here.')).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Open the Publix weekly ad' }),
    ).not.toBeInTheDocument();
  });
});

describe('BogoTab: groups and rows', () => {
  it('shows groups folded, with their counts, and opens one when its heading is clicked', async () => {
    const user = userEvent.setup();
    serve({ state: bogoState(threeItems()) });
    renderTab();

    const deli = (await screen.findByText('Deli (2)')).closest('details');
    const bakery = screen.getByText('Bakery (1)').closest('details');
    expect(deli).not.toHaveAttribute('open');
    expect(bakery).not.toHaveAttribute('open');

    await user.click(screen.getByText('Deli (2)'));

    expect(deli).toHaveAttribute('open');
    expect(bakery).not.toHaveAttribute('open');
  });

  it('opens the groups that match while the search box has text, and folds them again when it is cleared', async () => {
    const user = userEvent.setup();
    serve({ state: bogoState(threeItems()) });
    renderTab();
    await screen.findByText('Deli (2)');
    const search = screen.getByRole('searchbox', { name: 'Search pantry' });

    await user.type(search, 'hummus');
    expect(screen.getByText('Deli (1)').closest('details')).toHaveAttribute('open');

    await user.clear(search);
    expect(screen.getByText('Deli (2)').closest('details')).not.toHaveAttribute('open');
  });

  it("shows a row with its details and savings, and a Have line with the product's name, and a Similar line", async () => {
    const ad = matched(threeItems(), [{ itemId: 'itm_1', same: [prd(1)], similar: [prd(2)] }]);
    serve({ state: bogoState(ad) });
    renderTab();
    await screen.findByText('Deli (2)');

    const row = within(rowOf('Publix Hummus'));
    expect(row.getByText('10-oz cont.')).toBeInTheDocument();
    expect(row.getByText('BOGO')).toBeInTheDocument();
    expect(row.getByText('Have 2')).toBeInTheDocument();
    expect(row.getByText('2 Publix Hummus')).toBeInTheDocument();
    expect(row.getByText("Similar: 1 Lay's Classic Potato Chips")).toBeInTheDocument();
  });

  it('says None in stock for a checked item with nothing in the pantry', async () => {
    const ad = matched(threeItems(), []);
    serve({ state: bogoState(ad) });
    renderTab();
    await screen.findByText('Deli (2)');

    expect(within(rowOf('Baguette')).getByText('None in stock')).toBeInTheDocument();
  });

  it('says Checking stock… while the ad is not matched yet', async () => {
    serve({ state: bogoState(threeItems()) });
    renderTab();
    await screen.findByText('Deli (2)');

    expect(within(rowOf('Baguette')).getByText('Checking stock…')).toBeInTheDocument();
    expect(screen.queryByText(/Stock could not be checked/)).not.toBeInTheDocument();
  });

  it('says Stock not checked, with the notice, after the matcher gave up', async () => {
    serve({ state: bogoState({ ...threeItems(), matchGaveUp: true }) });
    renderTab();
    await screen.findByText('Deli (2)');

    expect(within(rowOf('Baguette')).getByText('Stock not checked')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Stock could not be checked against this ad. Everything else works as usual.',
      ),
    ).toBeInTheDocument();
  });

  it('says Stock not checked, with the notice, for an ad that ended before it was ever matched (F28)', async () => {
    serve({ state: bogoState(threeItems()), pantry: pantryOn('2026-12-16') });
    renderTab();
    await screen.findByText('Deli (2)');

    expect(within(rowOf('Baguette')).getByText('Stock not checked')).toBeInTheDocument();
    expect(screen.queryByText('Checking stock…')).not.toBeInTheDocument();
    expect(screen.getByText('This ad ended on Dec 15.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Stock could not be checked against this ad. Everything else works as usual.',
      ),
    ).toBeInTheDocument();
  });

  it('shows a name that looks like markup as text', async () => {
    const ad = bogoAd([{ name: '<b>x</b>', details: '<script>alert(1)</script>' }]);
    const { container } = (serve({ state: bogoState(ad) }), renderTab());

    expect((await screen.findAllByText('<b>x</b>')).length).toBeGreaterThan(0);
    expect(screen.getByText('<script>alert(1)</script>')).toBeInTheDocument();
    expect(container.querySelector('b, script')).toBeNull();
  });
});

describe('BogoTab: the To buy list', () => {
  it('adds an item to the To buy list with aria-pressed, and takes it off when pressed again', async () => {
    const user = userEvent.setup();
    const server = serve({ state: bogoState(threeItems()) });
    renderTab();
    await screen.findByText('Deli (2)');
    expect(screen.queryByRole('heading', { name: /^To buy/ })).not.toBeInTheDocument();

    const toggle = within(rowOf('Publix Hummus')).getByRole('button', { name: 'To buy' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);

    expect(await screen.findByRole('heading', { name: 'To buy (1)' })).toBeInTheDocument();
    expect(toBuyList().getByText('Publix Hummus')).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(server.posts).toEqual([
      { url: '/api/bogo/items/itm_1', body: { adId: 'ad_1', toBuy: true } },
    ]);

    await user.click(toggle);

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: /^To buy/ })).not.toBeInTheDocument(),
    );
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  it('lists marked items in the order they were marked, and the heading counts them all', async () => {
    const ad = marked(threeItems(), ['itm_3'], ['itm_1']);
    serve({ state: bogoState(ad) });
    renderTab();

    expect(await screen.findByRole('heading', { name: 'To buy (2)' })).toBeInTheDocument();
    const lines = toBuyList()
      .getAllByRole('checkbox')
      .map((box) => box.closest('li')?.textContent);
    expect(lines[0]).toContain('Olive Tapenade');
    expect(lines[1]).toContain('Publix Hummus');
  });

  it('strikes a line through when it is ticked, and the heading still counts it', async () => {
    const user = userEvent.setup();
    const server = serve({ state: bogoState(marked(threeItems(), ['itm_1'], ['itm_2'])) });
    renderTab();
    await screen.findByRole('heading', { name: 'To buy (2)' });
    const list = toBuyList();
    const box = list.getByRole('checkbox', { name: 'Publix Hummus, 10-oz cont.' });
    expect(box).not.toBeChecked();
    expect(list.getByText('Publix Hummus').closest('s')).toBeNull();

    await user.click(box);

    await waitFor(() =>
      expect(list.getByRole('checkbox', { name: /Publix Hummus/ })).toBeChecked(),
    );
    expect(list.getByText('Publix Hummus').closest('s')).not.toBeNull();
    expect(list.getByText('Baguette').closest('s')).toBeNull();
    expect(screen.getByRole('heading', { name: 'To buy (2)' })).toBeInTheDocument();
    expect(server.posts).toEqual([
      { url: '/api/bogo/items/itm_1', body: { adId: 'ad_1', bought: true } },
    ]);
  });

  it('shows the To buy list before the groups', async () => {
    serve({ state: bogoState(marked(threeItems(), ['itm_1'])) });
    renderTab();

    const heading = await screen.findByRole('heading', { name: 'To buy (1)' });
    const group = screen.getByText('Deli (2)');

    expect(heading.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('BogoTab: before the pantry has loaded', () => {
  it('says Loading the pantry… in place of the groups while the ad is here and the pantry is not', async () => {
    fetchMock.mockImplementation((input) =>
      String(input) === '/api/bogo'
        ? Promise.resolve(jsonResponse(bogoState(threeItems())))
        : new Promise<Response>(() => {}),
    );
    // The tab alone, without PantryLayout (which draws nothing until the pantry is there).
    render(
      <PantryProvider>
        <MemoryRouter initialEntries={['/bogo']}>
          <Routes>
            <Route element={<Outlet context={{ query: '' }} />}>
              <Route path="bogo" element={<BogoTab />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </PantryProvider>,
    );

    expect(await screen.findByText('Dec 9 – Dec 15 · Coweta Crossroads')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading the pantry…');
    expect(screen.queryByText('Deli (2)')).not.toBeInTheDocument();
  });
});

describe('BogoTab: Remove', () => {
  const question = 'Remove “Publix Hummus” from this ad? This cannot be undone.';

  it('asks first, and then the item is gone from its group and from the To buy list', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const server = serve({ state: bogoState(marked(threeItems(), ['itm_1'])) });
    renderTab();
    await screen.findByRole('heading', { name: 'To buy (1)' });

    await user.click(within(rowOf('Publix Hummus')).getByRole('button', { name: 'Remove' }));

    expect(confirm).toHaveBeenCalledWith(question);
    await waitFor(() => expect(screen.queryByText('Publix Hummus')).not.toBeInTheDocument());
    expect(screen.queryByRole('heading', { name: /^To buy/ })).not.toBeInTheDocument();
    expect(screen.getByText('Deli (1)')).toBeInTheDocument();
    expect(server.posts).toEqual([{ url: '/api/bogo/items/itm_1/remove', body: { adId: 'ad_1' } }]);
  });

  it('changes nothing when the person declines', async () => {
    const user = userEvent.setup();
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    const server = serve({ state: bogoState(threeItems()) });
    renderTab();
    await screen.findByText('Deli (2)');

    await user.click(within(rowOf('Publix Hummus')).getByRole('button', { name: 'Remove' }));

    expect(server.posts).toEqual([]);
    expect(screen.getByText('Publix Hummus')).toBeInTheDocument();
  });
});

describe('BogoTab: search', () => {
  it('narrows the groups to what matches and leaves the To buy list whole', async () => {
    const user = userEvent.setup();
    serve({ state: bogoState(marked(threeItems(), ['itm_2'])) });
    renderTab();
    await screen.findByText('Deli (2)');

    await user.type(screen.getByRole('searchbox', { name: 'Search pantry' }), 'hummus');

    expect(screen.getByText('Deli (1)')).toBeInTheDocument();
    expect(screen.queryByText(/^Bakery/)).not.toBeInTheDocument();
    expect(screen.queryByText('Olive Tapenade')).not.toBeInTheDocument();
    expect(toBuyList().getByText('Baguette')).toBeInTheDocument();
  });

  it('says Nothing matches when the search finds no item', async () => {
    const user = userEvent.setup();
    serve({ state: bogoState(threeItems()) });
    renderTab();
    await screen.findByText('Deli (2)');

    await user.type(screen.getByRole('searchbox', { name: 'Search pantry' }), 'zzz');

    expect(screen.getByText('Nothing matches “zzz”.')).toBeInTheDocument();
    expect(screen.queryByText('Deli (2)')).not.toBeInTheDocument();
  });
});

describe('BogoTab: a change that does not go through', () => {
  it('reloads and shows the new ad with no mark when the ad was replaced meanwhile', async () => {
    const user = userEvent.setup();
    const server = serve({
      state: bogoState(threeItems()),
      refuse: () =>
        jsonResponse(
          { error: { code: 'ad_replaced', message: 'The weekly ad was replaced' } },
          409,
        ),
    });
    renderTab();
    await screen.findByText('Deli (2)');
    server.replace(bogoState(bogoAd(['Salmon'], { id: 'ad_2' })));

    await user.click(within(rowOf('Publix Hummus')).getByRole('button', { name: 'To buy' }));

    expect(await screen.findByText('Salmon')).toBeInTheDocument();
    expect(screen.queryByText('Publix Hummus')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /^To buy/ })).not.toBeInTheDocument();
    expect(within(rowOf('Salmon')).getByRole('button', { name: 'To buy' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByRole('alert')).toHaveTextContent(messageFor('ad_replaced'));
  });

  it('shows the sentence and leaves the mark as it was when the change fails', async () => {
    const user = userEvent.setup();
    serve({
      state: bogoState(threeItems()),
      refuse: () =>
        jsonResponse({ error: { code: 'store_unavailable', message: 'disk full' } }, 503),
    });
    renderTab();
    await screen.findByText('Deli (2)');

    const toggle = within(rowOf('Publix Hummus')).getByRole('button', { name: 'To buy' });
    await user.click(toggle);

    expect(await screen.findByRole('alert')).toHaveTextContent(messageFor('store_unavailable'));
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('heading', { name: /^To buy/ })).not.toBeInTheDocument();
  });
});

describe('BogoTab: uploading', () => {
  const photo = () => new File(['x'], 'page.jpg', { type: 'image/jpeg' });

  beforeEach(() => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.resolve({ width: 800, height: 600, close: vi.fn() })),
    );
  });

  it('asks before replacing an ad that still has items to buy, and Keep the current ad changes nothing', async () => {
    const user = userEvent.setup();
    serve({ state: bogoState(marked(threeItems(), ['itm_1'])) });
    renderTab();
    await screen.findByText('Deli (2)');

    await user.upload(screen.getByLabelText('Weekly ad files'), photo());

    expect(
      await screen.findByText(
        'This replaces the current ad and its To buy list. 1 item is not bought yet.',
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep the current ad' }));

    expect(screen.getByRole('button', { name: 'Upload weekly ad' })).toBeInTheDocument();
    expect(screen.getByText('Publix Hummus', { selector: '.bogo-name' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain('/api/bogo/readings');
  });

  it('shows the new ad once Save is pressed', async () => {
    const user = userEvent.setup();
    const reading = {
      readingId: 'rd_1',
      pagesRead: [1],
      itemCount: 1,
      validFrom: '2026-12-09',
      validTo: '2026-12-15',
      storeName: 'Coweta Crossroads',
    };
    const replacement = bogoState(bogoAd(['Rotisserie Chicken']));
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url === '/api/pantry') return Promise.resolve(jsonResponse(pantryOn()));
      if (url === '/api/bogo') return Promise.resolve(jsonResponse(bogoState(null)));
      if (url.endsWith('/finish')) return Promise.resolve(jsonResponse(replacement));
      return Promise.resolve(
        jsonResponse(url.includes('/pages/') ? reading : { ...reading, pagesRead: [] }),
      );
    });
    renderTab();
    await screen.findByText(EMPTY_LINE);

    await user.upload(screen.getByLabelText('Weekly ad files'), photo());
    await user.click(await screen.findByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Rotisserie Chicken')).toBeInTheDocument();
    expect(screen.queryByText(EMPTY_LINE)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload weekly ad' })).toBeInTheDocument();
  });
});
