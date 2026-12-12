import { describe, expect, it } from 'vitest';
import { buildBogoView, newAd, type BogoAd, type BogoView } from './bogo';
import {
  EMPTY_WISHLIST,
  WISHLIST_LIMITS,
  WishRuleError,
  addWish,
  applyAnswers,
  buildWishlistView,
  cleanWishText,
  dismissNotice,
  recordGaveUp,
  removeWish,
  searchWishlist,
  wishesToCheck,
  type Wishlist,
} from './wishlist';

const AT = '2026-12-09T08:00:00.000Z';
const NOW = '2026-12-10T08:00:00.000Z';

/** An ad of plain Deli items itm_1, itm_2, ... valid 2026-12-09 to 2026-12-15. */
function adOf(names: Array<string | { name: string; details: string }>, adId = 'ad_1'): BogoAd {
  let next = 0;
  return newAd(
    names.map((entry) => ({
      name: typeof entry === 'string' ? entry : entry.name,
      details: typeof entry === 'string' ? '' : entry.details,
      savings: '',
      group: 'Deli',
      page: 1,
    })),
    { storeName: 'Coweta Crossroads', validFrom: '2026-12-09', validTo: '2026-12-15' },
    { adId, newItemId: () => `itm_${++next}` },
    AT,
  );
}

function viewOf(ad: BogoAd, today = '2026-12-10'): BogoView {
  return buildBogoView(ad, { products: [], stock: [] }, today, 'off');
}

/** A list of wishes w1, w2, ... added one minute apart, oldest first. */
function listOf(...texts: string[]): Wishlist {
  return texts.reduce(
    (list, text, index) => addWish(list, text, `w${index + 1}`, `2026-12-09T08:0${index}:00.000Z`),
    EMPTY_WISHLIST,
  );
}

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof WishRuleError ? error.code : 'other';
  }
  return undefined;
}

describe('cleanWishText', () => {
  it('cleanWishText collapses lines and tabs', () => {
    expect(cleanWishText("  Rao's\n\tmarinara  ")).toBe("Rao's marinara");
  });
});

describe('addWish', () => {
  it('addWish refuses one character, 81 characters and only spaces', () => {
    expect(codeOf(() => addWish(EMPTY_WISHLIST, 'a', 'w1', AT))).toBe('invalid_wish');
    expect(codeOf(() => addWish(EMPTY_WISHLIST, 'a'.repeat(81), 'w1', AT))).toBe('invalid_wish');
    expect(codeOf(() => addWish(EMPTY_WISHLIST, ' \n\t  ', 'w1', AT))).toBe('invalid_wish');
  });

  it('addWish accepts exactly 2 and exactly 80 characters', () => {
    const two = addWish(EMPTY_WISHLIST, 'ab', 'w1', AT);
    expect(two.wishes[0]?.text).toBe('ab');
    const eighty = addWish(EMPTY_WISHLIST, 'a'.repeat(80), 'w2', AT);
    expect(eighty.wishes[0]?.text).toHaveLength(80);
  });

  it('addWish tidies the text and starts the wish without an answer', () => {
    const list = addWish(EMPTY_WISHLIST, '  olive\n oil ', 'w1', AT);
    expect(list.wishes).toEqual([{ id: 'w1', text: 'olive oil', addedAt: AT, answer: null }]);
  });

  it('addWish refuses the same text in another case', () => {
    const list = addWish(EMPTY_WISHLIST, 'olive oil', 'w1', AT);
    expect(codeOf(() => addWish(list, 'Olive  Oil', 'w2', AT))).toBe('duplicate_wish');
  });

  it('addWish refuses the 101st wish', () => {
    let list = EMPTY_WISHLIST;
    for (let index = 0; index < WISHLIST_LIMITS.wishes; index++) {
      list = addWish(list, `wish ${index}`, `w${index}`, AT);
    }
    expect(list.wishes).toHaveLength(100);
    expect(codeOf(() => addWish(list, 'one more', 'w100', AT))).toBe('wishlist_full');
  });

  it('addWish clears gaveUpAdId', () => {
    const gaveUp = recordGaveUp(EMPTY_WISHLIST, 'ad_1');
    expect(gaveUp.gaveUpAdId).toBe('ad_1');
    expect(addWish(gaveUp, 'olive oil', 'w1', AT).gaveUpAdId).toBe('');
  });

  it('addWish does not change the list it was given', () => {
    const before = listOf('olive oil');
    const copy = structuredClone(before);
    addWish(before, 'rice', 'w2', AT);
    expect(before).toEqual(copy);
  });
});

describe('removeWish and dismissNotice', () => {
  it('removeWish takes the wish off the list', () => {
    const list = removeWish(listOf('olive oil', 'rice'), 'w1');
    expect(list.wishes.map((wish) => wish.id)).toEqual(['w2']);
  });

  it('removeWish throws unknown_wish for an id not on the list', () => {
    expect(codeOf(() => removeWish(listOf('olive oil'), 'w9'))).toBe('unknown_wish');
  });

  it('dismissNotice clears the started-again notice only', () => {
    const list: Wishlist = { ...listOf('olive oil'), startedAgainAt: AT, gaveUpAdId: 'ad_1' };
    const dismissed = dismissNotice(list);
    expect(dismissed.startedAgainAt).toBe('');
    expect(dismissed.gaveUpAdId).toBe('ad_1');
    expect(dismissed.wishes).toEqual(list.wishes);
  });
});

describe('wishesToCheck', () => {
  const list = listOf('olive oil', 'rice');

  it('wishesToCheck is empty with no ad, and for an ended ad', () => {
    expect(wishesToCheck(list, null, '2026-12-10')).toEqual([]);
    expect(wishesToCheck(list, adOf(['Olive oil']), '2026-12-16')).toEqual([]);
  });

  it('wishesToCheck includes every wish for a new ad id', () => {
    const answered = applyAnswers(list, 'ad_old', [], ['w1', 'w2'], NOW);
    expect(wishesToCheck(answered, adOf(['Olive oil']), '2026-12-10').map((w) => w.id)).toEqual([
      'w1',
      'w2',
    ]);
  });

  it('wishesToCheck includes an upcoming ad', () => {
    expect(wishesToCheck(list, adOf(['Olive oil']), '2026-12-08')).toHaveLength(2);
  });

  it('wishesToCheck skips a wish answered for this ad', () => {
    const answered = applyAnswers(list, 'ad_1', [], ['w1'], NOW);
    expect(wishesToCheck(answered, adOf(['Olive oil']), '2026-12-10').map((w) => w.id)).toEqual([
      'w2',
    ]);
  });
});

describe('applyAnswers', () => {
  it('applyAnswers stores the matched item ids with the ad and the time', () => {
    const list = applyAnswers(
      listOf('olive oil'),
      'ad_1',
      [{ wishId: 'w1', itemIds: ['itm_1', 'itm_1', 'itm_2'] }],
      ['w1'],
      NOW,
    );
    expect(list.wishes[0]?.answer).toEqual({
      adId: 'ad_1',
      itemIds: ['itm_1', 'itm_2'],
      checkedAt: NOW,
    });
  });

  it('applyAnswers gives a checked wish with no match an empty answer', () => {
    const list = applyAnswers(listOf('olive oil', 'rice'), 'ad_1', [], ['w1'], NOW);
    expect(list.wishes[0]?.answer).toEqual({ adId: 'ad_1', itemIds: [], checkedAt: NOW });
    expect(list.wishes[1]?.answer).toBeNull();
  });

  it('applyAnswers skips a wish removed meanwhile and keeps the others', () => {
    const afterRemoval = removeWish(listOf('olive oil', 'rice'), 'w1');
    const list = applyAnswers(
      afterRemoval,
      'ad_1',
      [
        { wishId: 'w1', itemIds: ['itm_1'] },
        { wishId: 'w2', itemIds: ['itm_2'] },
      ],
      ['w1', 'w2'],
      NOW,
    );
    expect(list.wishes.map((wish) => wish.id)).toEqual(['w2']);
    expect(list.wishes[0]?.answer?.itemIds).toEqual(['itm_2']);
  });

  it('applyAnswers keeps at most 10 item ids', () => {
    const ids = Array.from({ length: 15 }, (_, index) => `itm_${index + 1}`);
    const list = applyAnswers(
      listOf('olive oil'),
      'ad_1',
      [{ wishId: 'w1', itemIds: ids }],
      ['w1'],
      NOW,
    );
    expect(list.wishes[0]?.answer?.itemIds).toEqual(ids.slice(0, WISHLIST_LIMITS.dealsPerWish));
  });

  it('applyAnswers merges the entries of one wish, in the order given', () => {
    const list = applyAnswers(
      listOf('olive oil'),
      'ad_1',
      [
        { wishId: 'w1', itemIds: ['itm_1'] },
        { wishId: 'w1', itemIds: ['itm_2'] },
      ],
      ['w1'],
      NOW,
    );
    expect(list.wishes[0]?.answer?.itemIds).toEqual(['itm_1', 'itm_2']);
  });

  it('applyAnswers de-duplicates an overlap between entries of one wish', () => {
    const list = applyAnswers(
      listOf('olive oil'),
      'ad_1',
      [
        { wishId: 'w1', itemIds: ['itm_1', 'itm_2'] },
        { wishId: 'w1', itemIds: ['itm_2', 'itm_3'] },
      ],
      ['w1'],
      NOW,
    );
    expect(list.wishes[0]?.answer?.itemIds).toEqual(['itm_1', 'itm_2', 'itm_3']);
  });

  it('applyAnswers cuts the merged ids of one wish to 10', () => {
    const ids = Array.from({ length: 12 }, (_, index) => `itm_${index + 1}`);
    const list = applyAnswers(
      listOf('olive oil'),
      'ad_1',
      [
        { wishId: 'w1', itemIds: ids.slice(0, 6) },
        { wishId: 'w1', itemIds: ids.slice(6) },
      ],
      ['w1'],
      NOW,
    );
    expect(list.wishes[0]?.answer?.itemIds).toEqual(ids.slice(0, WISHLIST_LIMITS.dealsPerWish));
  });

  it('applyAnswers clears gaveUpAdId', () => {
    const gaveUp = recordGaveUp(listOf('olive oil'), 'ad_1');
    expect(applyAnswers(gaveUp, 'ad_1', [], ['w1'], NOW).gaveUpAdId).toBe('');
  });
});

describe('recordGaveUp', () => {
  it('recordGaveUp notes the ad and leaves the wishes alone', () => {
    const list = listOf('olive oil');
    const gaveUp = recordGaveUp(list, 'ad_2');
    expect(gaveUp.gaveUpAdId).toBe('ad_2');
    expect(gaveUp.wishes).toEqual(list.wishes);
  });
});

describe('buildWishlistView', () => {
  const ad = adOf(['Olive oil', 'Rice', 'Pasta']);
  const view = viewOf(ad);

  it('an answer for a replaced ad does not count: the wish reads as checking', () => {
    const list = applyAnswers(
      listOf('olive oil'),
      'ad_old',
      [{ wishId: 'w1', itemIds: ['itm_1'] }],
      ['w1'],
      NOW,
    );
    const result = buildWishlistView(list, ad, view, 'on', '2026-12-10');
    expect(result.matched).toEqual([]);
    expect(result.waiting.map((row) => [row.wish.id, row.state])).toEqual([['w1', 'checking']]);
  });

  it('a matched wish whose deals were all removed from the ad is waiting', () => {
    const list = applyAnswers(
      listOf('olive oil'),
      'ad_1',
      [{ wishId: 'w1', itemIds: ['itm_1'] }],
      ['w1'],
      NOW,
    );
    const trimmed: BogoAd = { ...ad, items: ad.items.filter((item) => item.id !== 'itm_1') };
    const result = buildWishlistView(list, trimmed, viewOf(trimmed), 'on', '2026-12-10');
    expect(result.matched).toEqual([]);
    expect(result.waiting.map((row) => [row.wish.id, row.state, row.deals.length])).toEqual([
      ['w1', 'waiting', 0],
    ]);
  });

  it('a matched wish lists its deals in ad order', () => {
    const list = applyAnswers(
      listOf('italian'),
      'ad_1',
      [{ wishId: 'w1', itemIds: ['itm_3', 'itm_1', 'itm_gone'] }],
      ['w1'],
      NOW,
    );
    const result = buildWishlistView(list, ad, view, 'on', '2026-12-10');
    expect(result.matched).toHaveLength(1);
    expect(result.matched[0]?.state).toBe('matched');
    expect(result.matched[0]?.deals.map((row) => row.item.id)).toEqual(['itm_1', 'itm_3']);
  });

  it('a checked wish with no match is waiting', () => {
    const list = applyAnswers(listOf('caviar'), 'ad_1', [], ['w1'], NOW);
    const result = buildWishlistView(list, ad, view, 'on', '2026-12-10');
    expect(result.waiting.map((row) => row.state)).toEqual(['waiting']);
  });

  it('heading is upcoming before validFrom, this_week inside, none after validTo or with no ad', () => {
    const list = listOf('olive oil');
    const headingOn = (today: string): string =>
      buildWishlistView(list, ad, viewOf(ad, today), 'on', today).heading;
    expect(headingOn('2026-12-08')).toBe('upcoming');
    expect(headingOn('2026-12-09')).toBe('this_week');
    expect(headingOn('2026-12-15')).toBe('this_week');
    expect(headingOn('2026-12-16')).toBe('none');
    expect(buildWishlistView(list, null, null, 'on', '2026-12-10').heading).toBe('none');
  });

  it('with no ad, or an ended ad, every wish is waiting', () => {
    const list = applyAnswers(
      listOf('olive oil', 'rice'),
      'ad_1',
      [{ wishId: 'w1', itemIds: ['itm_1'] }],
      ['w1'],
      NOW,
    );
    const none = buildWishlistView(list, null, null, 'on', '2026-12-10');
    expect(none.matched).toEqual([]);
    expect(none.waiting.map((row) => row.state)).toEqual(['waiting', 'waiting']);
    const ended = buildWishlistView(list, ad, viewOf(ad, '2026-12-16'), 'on', '2026-12-16');
    expect(ended.matched).toEqual([]);
    expect(ended.waiting.map((row) => row.state)).toEqual(['waiting', 'waiting']);
  });

  it('checking off gives not_checked; gaveUpAdId for this ad gives not_checked', () => {
    const list = listOf('olive oil');
    const off = buildWishlistView(list, ad, view, 'off', '2026-12-10');
    expect(off.waiting.map((row) => row.state)).toEqual(['not_checked']);
    const gaveUp = buildWishlistView(recordGaveUp(list, 'ad_1'), ad, view, 'on', '2026-12-10');
    expect(gaveUp.waiting.map((row) => row.state)).toEqual(['not_checked']);
    const gaveUpOther = buildWishlistView(recordGaveUp(list, 'ad_0'), ad, view, 'on', '2026-12-10');
    expect(gaveUpOther.waiting.map((row) => row.state)).toEqual(['checking']);
  });

  it('matched is oldest first, waiting newest first', () => {
    const list = applyAnswers(
      listOf('olive oil', 'rice', 'pasta', 'caviar'),
      'ad_1',
      [
        { wishId: 'w1', itemIds: ['itm_1'] },
        { wishId: 'w3', itemIds: ['itm_3'] },
      ],
      ['w1', 'w3'],
      NOW,
    );
    const result = buildWishlistView(list, ad, view, 'on', '2026-12-10');
    expect(result.matched.map((row) => row.wish.id)).toEqual(['w1', 'w3']);
    expect(result.waiting.map((row) => row.wish.id)).toEqual(['w4', 'w2']);
  });
});

describe('searchWishlist', () => {
  const ad = adOf([
    { name: 'Olive oil', details: 'Extra virgin' },
    { name: 'Rice', details: '' },
  ]);

  const list = applyAnswers(
    listOf('Pasta sauce', 'Cooking oil', 'Caviar'),
    'ad_1',
    [{ wishId: 'w2', itemIds: ['itm_1'] }],
    ['w1', 'w2'],
    NOW,
  );
  const view = buildWishlistView(list, ad, viewOf(ad), 'on', '2026-12-10');

  it("searchWishlist matches wish text and a deal's name", () => {
    const byText = searchWishlist(view, 'SAUCE');
    expect(byText.waiting.map((row) => row.wish.id)).toEqual(['w1']);
    expect(byText.matched).toEqual([]);

    const byDealName = searchWishlist(view, 'olive');
    expect(byDealName.matched.map((row) => row.wish.id)).toEqual(['w2']);
    expect(byDealName.waiting).toEqual([]);
  });

  it("searchWishlist matches a deal's details", () => {
    expect(searchWishlist(view, 'virgin').matched.map((row) => row.wish.id)).toEqual(['w2']);
  });

  it('searchWishlist with an empty query returns the view unchanged', () => {
    expect(searchWishlist(view, '   ')).toBe(view);
  });

  it('searchWishlist keeps the heading', () => {
    expect(searchWishlist(view, 'nothing here').heading).toBe('this_week');
  });
});

describe('unknown fields', () => {
  it('unknown fields on the list and on a wish survive addWish, removeWish and applyAnswers', () => {
    const base = listOf('olive oil', 'rice');
    const first = base.wishes[0];
    if (!first) throw new Error('test setup');
    const withExtras = {
      ...base,
      note: 'kept',
      wishes: [{ ...first, colour: 'green' }, ...base.wishes.slice(1)],
    } as Wishlist;

    const noteOf = (list: Wishlist): unknown => (list as unknown as { note?: unknown }).note;
    const colourOf = (list: Wishlist, id: string): unknown =>
      (list.wishes.find((wish) => wish.id === id) as unknown as { colour?: unknown } | undefined)
        ?.colour;

    const added = addWish(withExtras, 'pasta', 'w3', AT);
    expect(noteOf(added)).toBe('kept');
    expect(colourOf(added, 'w1')).toBe('green');

    const removed = removeWish(withExtras, 'w2');
    expect(noteOf(removed)).toBe('kept');
    expect(colourOf(removed, 'w1')).toBe('green');

    const answered = applyAnswers(withExtras, 'ad_1', [], ['w1'], NOW);
    expect(noteOf(answered)).toBe('kept');
    expect(colourOf(answered, 'w1')).toBe('green');

    expect(noteOf(dismissNotice(withExtras))).toBe('kept');
    expect(noteOf(recordGaveUp(withExtras, 'ad_1'))).toBe('kept');
  });
});
