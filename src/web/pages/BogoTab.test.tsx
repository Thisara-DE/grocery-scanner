import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markItem, removeItem, type BogoAd } from '../../domain/bogo';
import { addCommand, prd } from '../../domain/test-helpers';
import {
  addWish,
  dismissNotice,
  removeWish,
  WishRuleError,
  type Wish,
} from '../../domain/wishlist';
import type { BogoState } from '../../server/bogo-routes';
import type { PantrySnapshot } from '../../server/service';
import type { WishlistState } from '../../server/wishlist-routes';
import { bogoAd, bogoState, marked, matched, wishlistState } from '../bogo/test-bogo';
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
function serve(options: {
  state: BogoState;
  pantry?: PantrySnapshot;
  refuse?: () => Response;
  /** The wishlist the server holds at first: an empty one, checking on, unless given. */
  wishlist?: WishlistState;
  /** Makes every wishlist change fail: the answer, or a rejection for a request that got none. */
  refuseWish?: () => Promise<Response>;
}) {
  let state = options.state;
  let wishes = options.wishlist ?? wishlistState([]);
  const posts: Array<{ url: string; body: unknown }> = [];
  fetchMock.mockImplementation((input, init) => {
    const url = String(input);
    if (url === '/api/pantry') return Promise.resolve(jsonResponse(options.pantry ?? pantryOn()));
    if (url === '/api/bogo') return Promise.resolve(jsonResponse(state));
    if (url === '/api/wishlist') return Promise.resolve(jsonResponse(wishes));
    if (url.startsWith('/api/wishlist/')) {
      const wishBody = JSON.parse(String(init?.body)) as { text?: string };
      posts.push({ url, body: wishBody });
      if (options.refuseWish) return options.refuseWish();
      try {
        const list = wishes.wishlist;
        wishes = {
          ...wishes,
          wishlist: url.endsWith('/notice/dismiss')
            ? dismissNotice(list)
            : url.endsWith('/remove')
              ? removeWish(list, url.split('/')[4] ?? '')
              : addWish(list, wishBody.text ?? '', 'wsh_new', '2026-12-10T12:00:00.000Z'),
        };
      } catch (error) {
        if (!(error instanceof WishRuleError)) throw error;
        return Promise.resolve(
          jsonResponse({ error: { code: error.code, message: error.message } }, 409),
        );
      }
      return Promise.resolve(jsonResponse(wishes));
    }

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
    /** What the server holds of the wishlist from now on (a change that got lost, say). */
    replaceWishlist(next: WishlistState) {
      wishes = next;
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
      if (String(input) === '/api/wishlist')
        return Promise.resolve(jsonResponse(wishlistState([])));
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
        : String(input) === '/api/wishlist'
          ? Promise.resolve(jsonResponse(wishlistState(['Butter'])))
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
    // The wishlist is here, but it is drawn against the ad, which needs the pantry.
    await waitFor(() =>
      expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain('/api/wishlist'),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByRole('heading', { name: 'Wishlist' })).not.toBeInTheDocument();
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
      if (url === '/api/wishlist') return Promise.resolve(jsonResponse(wishlistState([])));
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

describe('BogoTab: the wishlist', () => {
  const answered = (id: string, text: string, itemIds: string[]): Partial<Wish> => ({
    id,
    text,
    answer: { adId: 'ad_1', itemIds, checkedAt: '2026-12-09T10:00:00.000Z' },
  });
  const wishlistRegion = () => within(screen.getByRole('region', { name: 'Wishlist' }));
  const wishCalls = () =>
    fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url === '/api/wishlist');
  const NO_AD_LINE = "Upload this week's ad to check your wishlist.";

  it('is drawn with no ad saved, listing each wish and asking for the ad', async () => {
    serve({ state: bogoState(null), wishlist: wishlistState(['Kerrygold butter']) });
    renderTab();

    expect(await screen.findByText(EMPTY_LINE)).toBeInTheDocument();
    expect(wishlistRegion().getByText('Kerrygold butter')).toBeInTheDocument();
    expect(wishlistRegion().getByText(NO_AD_LINE)).toBeInTheDocument();
    expect(wishlistRegion().getByLabelText('Add an item')).toBeInTheDocument();
  });

  it('leaves the ad line out when uploads are off', async () => {
    serve({ state: bogoState(null, 'off'), wishlist: wishlistState(['Kerrygold butter']) });
    renderTab();

    expect(await screen.findByText('Kerrygold butter')).toBeInTheDocument();
    expect(screen.queryByText(NO_AD_LINE)).not.toBeInTheDocument();
  });

  it('is drawn before the To buy list and the groups', async () => {
    serve({
      state: bogoState(marked(threeItems(), ['itm_2'])),
      wishlist: wishlistState([answered('wsh_1', 'Hummus', ['itm_1'])]),
    });
    renderTab();

    const wishlist = await screen.findByRole('region', { name: 'Wishlist' });
    const toBuy = screen.getByRole('region', { name: 'To buy (1)' });
    const group = screen.getByText('Deli (2)');
    expect(wishlist.compareDocumentPosition(toBuy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(wishlist.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says why when the wishlist is unavailable, with no add field, and the ad still shows', async () => {
    serve({ state: bogoState(threeItems()), wishlist: wishlistState([], { available: false }) });
    renderTab();

    expect(await screen.findByText('The wishlist could not be loaded')).toBeInTheDocument();
    expect(screen.queryByLabelText('Add an item')).not.toBeInTheDocument();
    expect(screen.getByText('Deli (2)')).toBeInTheDocument();
  });

  it('shows a matched wish with its deal, and To buy there marks the same item in the groups and the To buy list', async () => {
    const user = userEvent.setup();
    const server = serve({
      state: bogoState(matched(threeItems(), [{ itemId: 'itm_1', same: [prd(1)], similar: [] }])),
      wishlist: wishlistState([answered('wsh_1', 'hummus', ['itm_1'])]),
    });
    renderTab();
    const wishlist = within(await screen.findByRole('region', { name: 'Wishlist' }));
    expect(wishlist.getByRole('heading', { name: 'On BOGO this week (1)' })).toBeInTheDocument();
    const deal = within(wishlist.getByText('Publix Hummus').closest('li')!);
    expect(deal.getByText('Have 2')).toBeInTheDocument();
    expect(deal.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();

    await user.click(deal.getByRole('button', { name: 'To buy' }));

    expect(await screen.findByRole('heading', { name: 'To buy (1)' })).toBeInTheDocument();
    expect(toBuyList().getByText('Publix Hummus')).toBeInTheDocument();
    expect(deal.getByRole('button', { name: 'To buy' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(rowOf('Publix Hummus')).getByRole('button', { name: 'To buy' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(server.posts).toEqual([
      { url: '/api/bogo/items/itm_1', body: { adId: 'ad_1', toBuy: true } },
    ]);
  });

  it('reads On BOGO from <date> while the ad has not started', async () => {
    serve({
      state: bogoState(threeItems()),
      pantry: pantryOn('2026-12-08'),
      wishlist: wishlistState([answered('wsh_1', 'hummus', ['itm_1'])]),
    });
    renderTab();

    expect(
      await screen.findByRole('heading', { name: 'On BOGO from Dec 9 (1)' }),
    ).toBeInTheDocument();
  });

  it('says Checking… for a wish the ad has not been read for, and Not checked once checking is off', async () => {
    serve({ state: bogoState(threeItems()), wishlist: wishlistState(['Butter']) });
    const { unmount } = renderTab();

    expect(await screen.findByText('Checking…')).toBeInTheDocument();
    unmount();

    serve({
      state: bogoState(threeItems()),
      wishlist: wishlistState(['Butter'], { checking: 'off' }),
    });
    renderTab();

    expect(await screen.findByText('Not checked')).toBeInTheDocument();
    expect(
      screen.getByText('Your wishlist is not being checked against the ad here.'),
    ).toBeInTheDocument();
  });

  it('says the checker gave up when it did, and Not checked on the wish', async () => {
    const state = wishlistState(['Butter']);
    serve({
      state: bogoState(threeItems()),
      wishlist: { ...state, wishlist: { ...state.wishlist, gaveUpAdId: 'ad_1' } },
    });
    renderTab();

    expect(
      await screen.findByText('The wishlist could not be checked against this ad.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Not checked')).toBeInTheDocument();
  });

  it('shows the started-again notice, and Dismiss clears it', async () => {
    const user = userEvent.setup();
    const state = wishlistState(['Butter']);
    const server = serve({
      state: bogoState(null),
      wishlist: {
        ...state,
        wishlist: { ...state.wishlist, startedAgainAt: '2026-12-09T08:00:00.000Z' },
      },
    });
    renderTab();
    expect(
      await screen.findByText('The wishlist could not be read and was started again'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));

    await waitFor(() => expect(screen.queryByText(/started again/)).not.toBeInTheDocument());
    expect(server.posts).toEqual([{ url: '/api/wishlist/notice/dismiss', body: {} }]);
  });

  describe('adding', () => {
    it('sends the text, clears the field, and lists the new wish', async () => {
      const user = userEvent.setup();
      const server = serve({ state: bogoState(null) });
      renderTab();
      const field = await screen.findByLabelText('Add an item');

      await user.type(field, 'Kerrygold butter');
      await user.click(screen.getByRole('button', { name: 'Add' }));

      expect(await wishlistRegion().findByText('Kerrygold butter')).toBeInTheDocument();
      expect(field).toHaveValue('');
      expect(server.posts).toEqual([
        { url: '/api/wishlist/wishes', body: { text: 'Kerrygold butter' } },
      ]);
    });

    it('keeps the text and shows the sentence when it is already on the list, and does not reload', async () => {
      const user = userEvent.setup();
      serve({ state: bogoState(null), wishlist: wishlistState(['Butter']) });
      renderTab();
      const field = await screen.findByLabelText('Add an item');
      const loads = wishCalls().length;

      await user.type(field, 'butter{Enter}');

      expect(await screen.findByRole('alert')).toHaveTextContent('That is already on the wishlist');
      expect(field).toHaveValue('butter');
      expect(wishCalls()).toHaveLength(loads);
    });

    it('reloads the list after an add whose answer never came, so the tab shows what the server holds', async () => {
      const user = userEvent.setup();
      const server = serve({
        state: bogoState(null),
        refuseWish: () => Promise.reject(new TypeError('offline')),
      });
      renderTab();
      const field = await screen.findByLabelText('Add an item');
      // The request got through before the answer was lost.
      server.replaceWishlist(wishlistState(['Kerrygold butter']));

      await user.type(field, 'Kerrygold butter{Enter}');

      expect(await wishlistRegion().findByText('Kerrygold butter')).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent(messageFor('network_error'));
      expect(wishCalls()).toHaveLength(2);
      // The text stays: the add was reported as not done.
      expect(field).toHaveValue('Kerrygold butter');
    });
  });

  describe('removing', () => {
    const question = 'Remove “Kerrygold butter” from the wishlist?';

    it('asks first, then sends the removal and the wish is gone', async () => {
      const user = userEvent.setup();
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
      const server = serve({
        state: bogoState(null),
        wishlist: wishlistState(['Kerrygold butter', 'Tide pods']),
      });
      renderTab();
      const row = (await screen.findByText('Kerrygold butter')).closest('li')!;

      await user.click(within(row).getByRole('button', { name: 'Remove' }));

      expect(confirm).toHaveBeenCalledWith(question);
      await waitFor(() => expect(screen.queryByText('Kerrygold butter')).not.toBeInTheDocument());
      expect(screen.getByText('Tide pods')).toBeInTheDocument();
      expect(server.posts).toEqual([{ url: '/api/wishlist/wishes/wsh_1/remove', body: {} }]);
    });

    it('sends nothing when the person declines', async () => {
      const user = userEvent.setup();
      vi.spyOn(window, 'confirm').mockReturnValue(false);
      const server = serve({
        state: bogoState(null),
        wishlist: wishlistState(['Kerrygold butter']),
      });
      renderTab();
      const row = (await screen.findByText('Kerrygold butter')).closest('li')!;

      await user.click(within(row).getByRole('button', { name: 'Remove' }));

      expect(server.posts).toEqual([]);
      expect(screen.getByText('Kerrygold butter')).toBeInTheDocument();
    });

    it('reloads the list after a removal the server could not answer, and shows what it holds', async () => {
      const user = userEvent.setup();
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      const server = serve({
        state: bogoState(null),
        wishlist: wishlistState(['Kerrygold butter', 'Tide pods']),
        refuseWish: () =>
          Promise.resolve(
            jsonResponse({ error: { code: 'wishlist_unavailable', message: 'x' } }, 503),
          ),
      });
      renderTab();
      const row = (await screen.findByText('Kerrygold butter')).closest('li')!;
      // The removal went through; only its answer failed.
      server.replaceWishlist(wishlistState([{ id: 'wsh_2', text: 'Tide pods' }]));

      await user.click(within(row).getByRole('button', { name: 'Remove' }));

      await waitFor(() => expect(screen.queryByText('Kerrygold butter')).not.toBeInTheDocument());
      expect(screen.getByText('Tide pods')).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent(messageFor('wishlist_unavailable'));
      expect(wishCalls()).toHaveLength(2);
    });

    it('does not reload after a refusal that says nothing was changed', async () => {
      const user = userEvent.setup();
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      serve({
        state: bogoState(null),
        wishlist: wishlistState(['Kerrygold butter']),
        refuseWish: () =>
          Promise.resolve(
            jsonResponse({ error: { code: 'wishlist_store_unavailable', message: 'x' } }, 503),
          ),
      });
      renderTab();
      const row = (await screen.findByText('Kerrygold butter')).closest('li')!;

      await user.click(within(row).getByRole('button', { name: 'Remove' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        messageFor('wishlist_store_unavailable'),
      );
      expect(wishCalls()).toHaveLength(1);
      expect(screen.getByText('Kerrygold butter')).toBeInTheDocument();
    });
  });

  describe('the search box', () => {
    const serveThree = () =>
      serve({
        state: bogoState(threeItems()),
        wishlist: wishlistState([
          answered('wsh_1', 'hummus', ['itm_1']),
          answered('wsh_2', 'bread', ['itm_2']),
          'Butter',
        ]),
      });

    it('narrows wishes by their text, and opens Still waiting for a match inside it', async () => {
      const user = userEvent.setup();
      serveThree();
      renderTab();
      await screen.findByRole('region', { name: 'Wishlist' });
      expect(
        wishlistRegion().getByText('Still waiting (1)').closest('details'),
      ).not.toHaveAttribute('open');

      await user.type(screen.getByRole('searchbox', { name: 'Search pantry' }), 'butter');

      const waiting = wishlistRegion().getByText('Still waiting (1)').closest('details');
      expect(waiting).toHaveAttribute('open');
      expect(wishlistRegion().queryByText('hummus')).not.toBeInTheDocument();
      expect(
        wishlistRegion().getByRole('heading', { name: 'On BOGO this week (0)' }),
      ).toBeVisible();
    });

    it("narrows wishes by their deal's name", async () => {
      const user = userEvent.setup();
      serveThree();
      renderTab();
      await screen.findByRole('region', { name: 'Wishlist' });

      await user.type(screen.getByRole('searchbox', { name: 'Search pantry' }), 'baguette');

      expect(
        wishlistRegion().getByRole('heading', { name: 'On BOGO this week (1)' }),
      ).toBeVisible();
      expect(wishlistRegion().getByText('Baguette')).toBeInTheDocument();
      expect(wishlistRegion().queryByText('hummus')).not.toBeInTheDocument();
      expect(wishlistRegion().queryByText('Butter')).not.toBeInTheDocument();
    });

    it('does not claim the list is empty when a search matches nothing', async () => {
      const user = userEvent.setup();
      serveThree();
      renderTab();
      await screen.findByRole('region', { name: 'Wishlist' });

      await user.type(screen.getByRole('searchbox', { name: 'Search pantry' }), 'zzz');

      expect(screen.queryByText(EMPTY_LINE_WISHLIST)).not.toBeInTheDocument();
    });
  });

  describe('when the wishlist cannot be loaded', () => {
    it('shows its own banner with Retry, and the ad still renders', async () => {
      const user = userEvent.setup();
      fetchMock.mockImplementation((input) => {
        const url = String(input);
        if (url === '/api/pantry') return Promise.resolve(jsonResponse(pantryOn()));
        if (url === '/api/bogo') return Promise.resolve(jsonResponse(bogoState(threeItems())));
        return Promise.resolve(
          jsonResponse({ error: { code: 'internal_error', message: 'x' } }, 500),
        );
      });
      renderTab();

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(messageFor('internal_error'));
      expect(await screen.findByText('Deli (2)')).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Wishlist' })).not.toBeInTheDocument();

      serve({ state: bogoState(threeItems()), wishlist: wishlistState(['Butter']) });
      await user.click(within(alert).getByRole('button', { name: 'Retry' }));

      expect(await screen.findByText('Butter')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });
});

const EMPTY_LINE_WISHLIST =
  'Items you are waiting to see on BOGO. Each weekly ad is checked for them.';
