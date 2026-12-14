import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi, type Mock } from 'vitest';
import { addCommand, prd } from '../../domain/test-helpers';
import { buildBogoView, type BogoAd, type BogoRow } from '../../domain/bogo';
import {
  buildWishlistView,
  searchWishlist,
  type Wish,
  type WishRow,
  type WishlistView,
} from '../../domain/wishlist';
import { bogoAd, matched, wishlistState } from '../bogo/test-bogo';
import { snapshotFrom } from '../test-snapshot';
import { BogoWishlist } from './BogoWishlist';

const EMPTY_LINE = 'Items you are waiting to see on BOGO. Each weekly ad is checked for them.';
const NO_AD_LINE = "Upload this week's ad to check your wishlist.";

/** Two jars of Rao's marinara in the pantry, so a deal can say what is in stock. */
const pantry = (today: string) =>
  snapshotFrom(
    [addCommand(1, { product: { newProduct: { name: "Rao's Marinara" } }, quantity: 2 })],
    today,
  );

function threeDeals(): BogoAd {
  return matched(
    bogoAd([
      { name: "Rao's Homemade Sauce", details: '24-oz jar', savings: 'Save up to 8.99' },
      { name: 'Colavita Olive Oil', details: '17-oz bot.', savings: 'Save up to 12.49' },
      { name: 'Garden Hummus' },
    ]),
    [
      { itemId: 'itm_1', same: [prd(1)], similar: [] },
      { itemId: 'itm_2', same: [], similar: [] },
      { itemId: 'itm_3', same: [], similar: [] },
    ],
  );
}

function wish(id: string, text: string, items: string[] = [], adId = 'ad_1'): Partial<Wish> {
  return {
    id,
    text,
    answer: { adId, itemIds: items, checkedAt: '2026-12-09T10:00:00.000Z' },
  };
}

/** The view the tab would draw: the wishes read against the ad, on the given day. */
function viewOf(
  wishes: ReadonlyArray<string | Partial<Wish>>,
  options: {
    ad?: BogoAd | null;
    today?: string;
    checking?: 'on' | 'off';
    gaveUpAdId?: string;
  } = {},
): WishlistView {
  const { ad = threeDeals(), today = '2026-12-10', checking = 'on', gaveUpAdId = '' } = options;
  const state = wishlistState(wishes);
  const list = { ...state.wishlist, gaveUpAdId };
  const bogo = ad === null ? null : buildBogoView(ad, pantry(today), today, 'on');
  return buildWishlistView(list, ad, bogo, checking, today);
}

interface Spies {
  onAdd: Mock<(text: string) => Promise<boolean>>;
  onRemove: Mock<(row: WishRow) => void>;
  onDismissNotice: Mock<() => void>;
  onToggleToBuy: Mock<(row: BogoRow) => void>;
}

/** Draws the section; the actions are spies (`onAdd` can be given, to answer as the test needs). */
function setup(
  view: WishlistView,
  overrides: Partial<Omit<ComponentProps<typeof BogoWishlist>, keyof Spies>> &
    Partial<Pick<Spies, 'onAdd'>> = {},
): Spies {
  const spies: Spies = {
    onAdd: vi.fn<(text: string) => Promise<boolean>>(() => Promise.resolve(true)),
    onRemove: vi.fn<(row: WishRow) => void>(),
    onDismissNotice: vi.fn<() => void>(),
    onToggleToBuy: vi.fn<(row: BogoRow) => void>(),
    ...overrides,
  };
  render(
    <BogoWishlist
      view={view}
      available
      checkingOff={false}
      gaveUp={false}
      startedAgain={false}
      upcomingFrom={null}
      uploadsOn
      searching={false}
      pending={new Set<string>()}
      {...overrides}
      {...spies}
    />,
  );
  return spies;
}

const stillWaiting = (count: number) => screen.getByText(`Still waiting (${count})`);

describe('BogoWishlist: what each state says', () => {
  it('explains an empty list, and offers the add field', () => {
    setup(viewOf([]));

    expect(screen.getByRole('heading', { name: 'Wishlist' })).toBeInTheDocument();
    expect(screen.getByText(EMPTY_LINE)).toBeInTheDocument();
    expect(screen.getByLabelText('Add an item')).toHaveAttribute('maxlength', '80');
    expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
    expect(screen.queryByText(/Still waiting/)).not.toBeInTheDocument();
    // The ad is live, so its heading is there even with nothing under it.
    expect(screen.getByRole('heading', { name: 'On BOGO this week (0)' })).toBeInTheDocument();
  });

  it('does not show the empty line while a search has narrowed the list to nothing', () => {
    setup(viewOf([]), { searching: true });

    expect(screen.queryByText(EMPTY_LINE)).not.toBeInTheDocument();
  });

  it('says it could not be loaded, with no add field and no Remove, when it is unavailable', () => {
    setup(viewOf(['Butter']), { available: false });

    expect(screen.getByText('The wishlist could not be loaded')).toBeInTheDocument();
    expect(screen.queryByLabelText('Add an item')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    expect(screen.queryByText(EMPTY_LINE)).not.toBeInTheDocument();
  });

  it('shows the started-again notice, and Dismiss asks for it to be cleared', async () => {
    const user = userEvent.setup();
    const props = setup(viewOf([]), { startedAgain: true });

    expect(screen.getByText('The wishlist could not be read and was started again')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));

    expect(props.onDismissNotice).toHaveBeenCalledTimes(1);
  });

  it('shows no notice when the list was not started again', () => {
    setup(viewOf([]));

    expect(screen.queryByText(/started again/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
  });

  it('says so when checking is off', () => {
    setup(viewOf(['Butter']), { checkingOff: true });

    expect(
      screen.getByText('Your wishlist is not being checked against the ad here.'),
    ).toBeInTheDocument();
  });

  it('says so when the checker gave up', () => {
    setup(viewOf(['Butter']), { gaveUp: true });

    expect(
      screen.getByText('The wishlist could not be checked against this ad.'),
    ).toBeInTheDocument();
  });

  it('says nothing about checking when it works', () => {
    setup(viewOf(['Butter']));

    expect(screen.queryByText(/not being checked/)).not.toBeInTheDocument();
    expect(screen.queryByText(/could not be checked/)).not.toBeInTheDocument();
  });

  it('asks for the ad when there is none and uploads are on', () => {
    setup(viewOf(['Butter'], { ad: null }), { uploadsOn: true });

    expect(screen.getByText(NO_AD_LINE)).toBeInTheDocument();
    expect(screen.getByText('Butter')).toBeInTheDocument();
  });

  it('leaves the ad line out where uploads are off', () => {
    setup(viewOf(['Butter'], { ad: null }), { uploadsOn: false });

    expect(screen.queryByText(NO_AD_LINE)).not.toBeInTheDocument();
    expect(screen.getByText('Butter')).toBeInTheDocument();
  });

  it('leaves the ad line out when the list is empty', () => {
    setup(viewOf([], { ad: null }));

    expect(screen.queryByText(NO_AD_LINE)).not.toBeInTheDocument();
    expect(screen.getByText(EMPTY_LINE)).toBeInTheDocument();
  });

  it('lists the wishes of an ended ad plainly under Still waiting', () => {
    setup(viewOf([wish('wsh_1', 'Hummus', ['itm_3'])], { today: '2026-12-16' }));

    expect(screen.getByText(NO_AD_LINE)).toBeInTheDocument();
    expect(stillWaiting(1)).toBeInTheDocument();
    expect(screen.queryByText(/^On BOGO/)).not.toBeInTheDocument();
  });
});

describe('BogoWishlist: matched wishes', () => {
  const matchedView = () =>
    viewOf([wish('wsh_1', "Rao's marinara", ['itm_1']), wish('wsh_2', 'Olive oil', ['itm_2'])]);

  it("shows a matched wish's deal with its name, savings, stock line and To buy, and no deal Remove", () => {
    setup(matchedView());

    expect(screen.getByRole('heading', { name: 'On BOGO this week (2)' })).toBeInTheDocument();
    const rao = screen.getByText("Rao's marinara").closest('li')!;
    const deal = within(within(rao).getByText("Rao's Homemade Sauce").closest('li')!);
    expect(deal.getByText('24-oz jar')).toBeInTheDocument();
    expect(deal.getByText('Save up to 8.99')).toBeInTheDocument();
    expect(deal.getByText('Have 2')).toBeInTheDocument();
    expect(deal.getByRole('button', { name: 'To buy' })).toHaveAttribute('aria-pressed', 'false');
    // The only Remove under a matched wish is the wish's own.
    expect(deal.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    expect(within(rao).getAllByRole('button', { name: 'Remove' })).toHaveLength(1);
  });

  it('shows None in stock for a deal with nothing in the pantry', () => {
    setup(matchedView());

    const oil = screen.getByText('Colavita Olive Oil').closest('li')!;
    expect(within(oil).getByText('None in stock')).toBeInTheDocument();
  });

  it('passes the deal row to onToggleToBuy', async () => {
    const user = userEvent.setup();
    const props = setup(matchedView());

    const oil = screen.getByText('Colavita Olive Oil').closest('li')!;
    await user.click(within(oil).getByRole('button', { name: 'To buy' }));

    expect(props.onToggleToBuy).toHaveBeenCalledTimes(1);
    expect(props.onToggleToBuy.mock.calls[0]![0].item.id).toBe('itm_2');
  });

  it('keeps the matched wishes in the order they were added, not folded', () => {
    setup(matchedView());

    const names = screen.getAllByRole('listitem').map((item) => item.textContent ?? '');
    expect(names.findIndex((text) => text.startsWith("Rao's marinara"))).toBeLessThan(
      names.findIndex((text) => text.startsWith('Olive oil')),
    );
    expect(screen.getByText('On BOGO this week (2)').closest('details')).toBeNull();
  });

  it('asks to remove the wish with its row', async () => {
    const user = userEvent.setup();
    const props = setup(matchedView());

    const rao = screen.getByText("Rao's marinara").closest('li')!;
    await user.click(within(rao).getAllByRole('button', { name: 'Remove' })[0]!);

    expect(props.onRemove).toHaveBeenCalledTimes(1);
    expect(props.onRemove.mock.calls[0]![0].wish.id).toBe('wsh_1');
  });

  it('reads On BOGO from <date> for an ad that has not started', () => {
    setup(viewOf([wish('wsh_1', 'Hummus', ['itm_3'])], { today: '2026-12-08' }), {
      upcomingFrom: '2026-12-09',
    });

    expect(screen.getByRole('heading', { name: 'On BOGO from Dec 9 (1)' })).toBeInTheDocument();
    expect(screen.queryByText(/this week/)).not.toBeInTheDocument();
  });

  it('shows the heading with (0) and no list under it when a live ad matches no wish', () => {
    setup(viewOf(['Butter']));

    const heading = screen.getByRole('heading', { name: 'On BOGO this week (0)' });
    expect(heading).toBeInTheDocument();
    expect(heading.closest('.bogo-wish-matched')?.querySelector('ul')).toBeNull();
    // With no matched wish, Still waiting is open.
    expect(stillWaiting(1).closest('details')).toHaveAttribute('open');
  });

  it('reads On BOGO from <date> (0) for an ad that has not started and matches no wish', () => {
    setup(viewOf(['Butter'], { today: '2026-12-08' }), { upcomingFrom: '2026-12-09' });

    expect(screen.getByRole('heading', { name: 'On BOGO from Dec 9 (0)' })).toBeInTheDocument();
    expect(stillWaiting(1).closest('details')).toHaveAttribute('open');
  });

  it('draws no On BOGO heading when there is no ad', () => {
    setup(viewOf(['Butter'], { ad: null }));

    expect(screen.queryByText(/^On BOGO/)).not.toBeInTheDocument();
  });

  it('disables the buttons of a wish and a deal with a change on its way', () => {
    setup(matchedView(), { pending: new Set(['wsh_1', 'itm_2']) });

    const rao = screen.getByText("Rao's marinara").closest('li')!;
    // The wish's own Remove waits; its deal's To buy does not.
    expect(within(rao).getAllByRole('button', { name: 'Remove' })[0]).toBeDisabled();
    expect(within(rao).getByRole('button', { name: 'To buy' })).toBeEnabled();
    const oil = screen.getByText('Colavita Olive Oil').closest('li')!;
    expect(within(oil).getByRole('button', { name: 'To buy' })).toBeDisabled();
  });
});

describe('BogoWishlist: Still waiting', () => {
  const withMatch = () => viewOf([wish('wsh_1', 'Hummus', ['itm_3']), 'Butter', 'Tide pods']);

  it('starts closed, with its count, when something is matched', () => {
    setup(withMatch());

    expect(stillWaiting(2).closest('details')).not.toHaveAttribute('open');
  });

  it('is open when nothing is matched', () => {
    setup(viewOf(['Butter', 'Tide pods']));

    expect(stillWaiting(2).closest('details')).toHaveAttribute('open');
  });

  it('is open while a search is on', () => {
    setup(withMatch(), { searching: true });

    expect(stillWaiting(2).closest('details')).toHaveAttribute('open');
  });

  it('lists the newest wish first, each with Remove, and says Checking… or Not checked', () => {
    const ad = threeDeals();
    const checking = viewOf(['Butter', 'Tide pods'], { ad: { ...ad, id: 'ad_2' } });
    setup(checking);

    const rows = within(stillWaiting(2).closest('details')!).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Tide pods');
    expect(rows[1]).toHaveTextContent('Butter');
    expect(rows[0]).toHaveTextContent('Checking…');
    expect(within(rows[0]!).getByRole('button', { name: 'Remove' })).toBeInTheDocument();
  });

  it('says Not checked when the checker gave up on the ad', () => {
    setup(viewOf(['Butter'], { gaveUpAdId: 'ad_1' }));

    expect(screen.getByText('Not checked')).toBeInTheDocument();
    expect(screen.queryByText('Checking…')).not.toBeInTheDocument();
  });

  it('says only the text for a wish the ad was checked for and found nothing', () => {
    setup(viewOf([wish('wsh_1', 'Butter', [])]));

    expect(screen.getByText('Butter')).toBeInTheDocument();
    expect(screen.queryByText('Checking…')).not.toBeInTheDocument();
    expect(screen.queryByText('Not checked')).not.toBeInTheDocument();
  });

  it('is left out when no wish is waiting', () => {
    setup(viewOf([wish('wsh_1', 'Hummus', ['itm_3'])]));

    expect(screen.queryByText(/Still waiting/)).not.toBeInTheDocument();
  });

  it('asks to remove a waiting wish', async () => {
    const user = userEvent.setup();
    const props = setup(viewOf(['Butter']));

    await user.click(screen.getByRole('button', { name: 'Remove' }));

    expect(props.onRemove.mock.calls[0]![0].wish.text).toBe('Butter');
  });
});

describe('BogoWishlist: adding', () => {
  it('adds on the button, clears the field when it worked, and puts the focus back in it', async () => {
    const user = userEvent.setup();
    const props = setup(viewOf([]));
    const field = screen.getByLabelText('Add an item');

    await user.type(field, 'Kerrygold butter');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    expect(props.onAdd).toHaveBeenCalledWith('Kerrygold butter');
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
  });

  it('adds on Enter', async () => {
    const user = userEvent.setup();
    const props = setup(viewOf([]));

    await user.type(screen.getByLabelText('Add an item'), 'Tide pods{Enter}');

    expect(props.onAdd).toHaveBeenCalledWith('Tide pods');
  });

  it('keeps the text when it was not added', async () => {
    const user = userEvent.setup();
    const props = setup(viewOf([]), {
      onAdd: vi.fn<(text: string) => Promise<boolean>>(() => Promise.resolve(false)),
    });
    const field = screen.getByLabelText('Add an item');

    await user.type(field, 'Butter');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    expect(props.onAdd).toHaveBeenCalledTimes(1);
    expect(field).toHaveValue('Butter');
  });

  it('does nothing for an empty field', async () => {
    const user = userEvent.setup();
    const props = setup(viewOf([]));

    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.type(screen.getByLabelText('Add an item'), '   {Enter}');

    expect(props.onAdd).not.toHaveBeenCalled();
  });

  it('waits for the answer before it takes another add', async () => {
    const user = userEvent.setup();
    let finish: (added: boolean) => void = () => undefined;
    const props = setup(viewOf([]), {
      onAdd: vi.fn<(text: string) => Promise<boolean>>(
        () => new Promise<boolean>((resolve) => (finish = resolve)),
      ),
    });

    await user.type(screen.getByLabelText('Add an item'), 'Butter{Enter}');
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(props.onAdd).toHaveBeenCalledTimes(1);

    finish(true);
    await screen.findByDisplayValue('');
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
  });
});

describe('BogoWishlist: a narrowed view', () => {
  it('shows only the wishes whose text the search matched', () => {
    const view = viewOf([
      wish('wsh_1', "Rao's marinara", ['itm_1']),
      wish('wsh_2', 'Olive oil', ['itm_2']),
      'Butter',
    ]);

    setup(searchWishlist(view, 'butter'), { searching: true });
    expect(screen.getByText('Butter')).toBeInTheDocument();
    expect(screen.queryByText("Rao's marinara")).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'On BOGO this week (0)' })).toBeInTheDocument();
  });

  it("narrows by a deal's name", () => {
    const view = viewOf([
      wish('wsh_1', "Rao's marinara", ['itm_1']),
      wish('wsh_2', 'Olive oil', ['itm_2']),
      'Butter',
    ]);

    setup(searchWishlist(view, 'colavita'), { searching: true });

    expect(screen.getByText('Olive oil')).toBeInTheDocument();
    expect(screen.getByText('Colavita Olive Oil')).toBeInTheDocument();
    expect(screen.queryByText("Rao's marinara")).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'On BOGO this week (1)' })).toBeInTheDocument();
  });
});
