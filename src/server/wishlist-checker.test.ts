import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newAd, type BogoAd } from '../domain/bogo';
import { NOW } from '../domain/test-helpers';
import { BogoCallFailedError, BogoUnavailableError } from './bogo-reader';
import type { MatchItem, WishChecker } from './bogo-reader';
import { BogoService } from './bogo-service';
import { MemoryBogoStore } from './bogo-store';
import { PantryService } from './service';
import { MemoryStore } from './store';
import { WishlistChecker } from './wishlist-checker';
import { WishlistService } from './wishlist-service';
import { MemoryWishlistStore, WishlistUnreadableError, type WishlistStore } from './wishlist-store';

const SECOND = 1000;
const MINUTE = 60_000;

type Answer = Array<{ wish: number; items: number[] }>;

interface Call {
  wishes: readonly string[];
  items: readonly MatchItem[];
}

/** Records every call and how many were in flight at once; the answer comes from a function. */
class FakeChecker implements WishChecker {
  calls: Call[] = [];
  inFlight = 0;
  maxInFlight = 0;

  constructor(
    // By default, the first wish matches the first item.
    private answer: (callNumber: number, call: Call) => Answer | Promise<Answer> = () => [
      { wish: 0, items: [0] },
    ],
  ) {}

  async check(wishes: readonly string[], items: readonly MatchItem[]): Promise<Answer> {
    const call = { wishes, items };
    this.calls.push(call);
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      await Promise.resolve();
      return await this.answer(this.calls.length, call);
    } finally {
      this.inFlight -= 1;
    }
  }
}

/** A call that stays in flight until the test lets it go. */
function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

/** An ad of three items. Two ads made here share item ids, on purpose. */
function anAd(adId = 'ad_1', validTo = '2026-12-15', itemCount = 3): BogoAd {
  let next = 0;
  const found = [
    { name: 'Publix Hummus', details: '8 oz', savings: '', group: 'Deli', page: 1 },
    { name: 'Baguette', details: '', savings: '', group: 'Bakery', page: 1 },
    { name: "Lay's Potato Chips", details: '8 oz', savings: '', group: 'Snacks', page: 1 },
  ].slice(0, itemCount);
  return newAd(
    found,
    { storeName: 'Coweta Crossroads', validFrom: '2026-12-09', validTo },
    { adId, newItemId: () => `itm_${++next}` },
    '2026-12-09T10:00:00.000Z',
  );
}

async function setup(
  checker: WishChecker,
  log: (line: string) => void = () => undefined,
  wishlistStore: WishlistStore = new MemoryWishlistStore(),
) {
  // The pantry's date is 2026-12-08, so an ad valid from 2026-12-09 is upcoming.
  const pantry = new PantryService(new MemoryStore(), () => new Date(NOW), 'UTC');
  await pantry.init();
  const bogo = new BogoService(
    new MemoryBogoStore(),
    () => new Date(),
    () => undefined,
  );
  await bogo.init();
  let next = 0;
  const wishlist = new WishlistService(
    wishlistStore,
    () => new Date(),
    () => `wsh_${++next}`,
    () => undefined,
  );
  await wishlist.init();
  const wishlistChecker = new WishlistChecker({
    wishlist,
    bogo,
    pantry,
    checker,
    now: () => Date.now(),
    log,
  });
  return { pantry, bogo, wishlist, wishlistChecker };
}

/** Lets timers and the microtasks they start run, then waits for any run in flight. */
async function advance(wishlistChecker: WishlistChecker, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await wishlistChecker.idle();
}

const wishNamed = (wishlist: WishlistService, text: string) =>
  wishlist.snapshot().list.wishes.find((wish) => wish.text === text);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('WishlistChecker', () => {
  it('a saved ad checks every wish in one call, and the answer is stored as item ids', async () => {
    // Wish 0 matches items 2 and 0; wish 1 matches nothing; position 9 and wish 7 are not in the lists.
    const fake = new FakeChecker(() => [
      { wish: 0, items: [2, 0, 9] },
      { wish: 7, items: [0] },
    ]);
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await wishlist.add('hummus');
    await wishlist.add('butter');
    await bogo.replace(anAd());

    wishlistChecker.start();
    await wishlistChecker.idle();

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.wishes).toEqual(['hummus', 'butter']);
    expect(fake.calls[0]?.items).toEqual([
      { name: 'Publix Hummus', details: '8 oz' },
      { name: 'Baguette', details: '' },
      { name: "Lay's Potato Chips", details: '8 oz' },
    ]);
    expect(wishNamed(wishlist, 'hummus')?.answer).toMatchObject({
      adId: 'ad_1',
      itemIds: ['itm_3', 'itm_1'],
    });
    // Checked and found nothing is an answer too.
    expect(wishNamed(wishlist, 'butter')?.answer).toMatchObject({ adId: 'ad_1', itemIds: [] });
    wishlistChecker.stop();
  });

  it('an ad saved after the start is checked without anyone asking', async () => {
    const fake = new FakeChecker();
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await wishlist.add('hummus');
    wishlistChecker.start();
    await wishlistChecker.idle();
    expect(fake.calls).toHaveLength(0);

    await bogo.replace(anAd());
    await wishlistChecker.idle();

    expect(fake.calls).toHaveLength(1);
    wishlistChecker.stop();
  });

  it('three adds inside 5 seconds make one call', async () => {
    const fake = new FakeChecker(() => []);
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await bogo.replace(anAd());
    wishlistChecker.start();
    await wishlistChecker.idle();
    expect(fake.calls).toHaveLength(0);

    await wishlist.add('hummus');
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    await wishlist.add('chips');
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    await wishlist.add('bread');

    // 4.9 seconds after the last add: still waiting.
    await advance(wishlistChecker, 4900);
    expect(fake.calls).toHaveLength(0);
    await advance(wishlistChecker, 100);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.wishes).toEqual(['hummus', 'chips', 'bread']);
    wishlistChecker.stop();
  });

  it('an add checks only the new wish', async () => {
    const fake = new FakeChecker(() => []);
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await wishlist.add('hummus');
    await bogo.replace(anAd());
    wishlistChecker.start();
    await wishlistChecker.idle();
    expect(fake.calls).toHaveLength(1);

    await wishlist.add('chips');
    await advance(wishlistChecker, 5 * SECOND);

    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1]?.wishes).toEqual(['chips']);
    wishlistChecker.stop();
  });

  it('a remove makes no call', async () => {
    const fake = new FakeChecker(() => []);
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await wishlist.add('hummus');
    await wishlist.add('chips');
    await bogo.replace(anAd());
    wishlistChecker.start();
    await wishlistChecker.idle();
    expect(fake.calls).toHaveLength(1);

    await wishlist.remove('wsh_1');
    await advance(wishlistChecker, 10 * MINUTE);

    expect(fake.calls).toHaveLength(1);
    wishlistChecker.stop();
  });

  it('no ad, and an ended ad, make no call', async () => {
    const fake = new FakeChecker();
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await wishlist.add('hummus');
    wishlistChecker.start();
    await advance(wishlistChecker, 5 * MINUTE);
    expect(fake.calls).toHaveLength(0);

    // The household's date is 2026-12-08: an ad that ended on the 7th is over.
    await bogo.replace(anAd('ad_old', '2026-12-07'));
    await advance(wishlistChecker, 5 * MINUTE);
    expect(fake.calls).toHaveLength(0);
    expect(wishNamed(wishlist, 'hummus')?.answer).toBeNull();
    wishlistChecker.stop();
  });

  it('an upcoming ad is checked', async () => {
    const fake = new FakeChecker();
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await wishlist.add('hummus');
    // Valid from 2026-12-09, and the household's date is 2026-12-08.
    await bogo.replace(anAd());
    wishlistChecker.start();
    await wishlistChecker.idle();

    expect(fake.calls).toHaveLength(1);
    wishlistChecker.stop();
  });

  it('an ad with no items records empty answers without a call', async () => {
    const fake = new FakeChecker();
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await wishlist.add('hummus');
    await bogo.replace(anAd('ad_1', '2026-12-15', 0));
    wishlistChecker.start();
    await wishlistChecker.idle();

    expect(fake.calls).toHaveLength(0);
    expect(wishNamed(wishlist, 'hummus')?.answer).toMatchObject({ adId: 'ad_1', itemIds: [] });
    wishlistChecker.stop();
  });

  it('no call is made while the wishlist is unavailable', async () => {
    const fake = new FakeChecker();
    const unreadable: WishlistStore = {
      load: () => Promise.reject(new WishlistUnreadableError('EACCES')),
      save: () => Promise.reject(new Error('must not be called')),
    };
    const { bogo, wishlist, wishlistChecker } = await setup(fake, undefined, unreadable);
    expect(wishlist.snapshot().available).toBe(false);
    await bogo.replace(anAd());
    wishlistChecker.start();
    await advance(wishlistChecker, 5 * MINUTE);

    expect(fake.calls).toHaveLength(0);
    wishlistChecker.stop();
  });

  it('the ad replaced during a call: the answers are stored for the old ad id and the new ad is checked next', async () => {
    const hold = gate();
    const fake = new FakeChecker(async (callNumber) => {
      if (callNumber === 1) await hold.opened;
      return [{ wish: 0, items: [0] }];
    });
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await wishlist.add('hummus');
    await bogo.replace(anAd('ad_1'));
    const answerAdIds: Array<string | undefined> = [];
    wishlist.onChanged((list) => answerAdIds.push(list.wishes[0]?.answer?.adId));
    wishlistChecker.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls).toHaveLength(1); // in flight, for ad_1

    await bogo.replace(anAd('ad_2'));
    hold.open();
    await wishlistChecker.idle();

    // The first answer was stored under ad_1, so it says nothing about ad_2; then ad_2 was checked.
    expect(answerAdIds).toEqual(['ad_1', 'ad_2']);
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1]?.wishes).toEqual(['hummus']);
    expect(fake.maxInFlight).toBe(1);
    wishlistChecker.stop();
  });

  it('a wish removed during a call is not brought back, and the others keep their answers', async () => {
    const hold = gate();
    const fake = new FakeChecker(async () => {
      await hold.opened;
      return [
        { wish: 0, items: [0] },
        { wish: 1, items: [1] },
      ];
    });
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await wishlist.add('hummus');
    await wishlist.add('bread');
    await bogo.replace(anAd());
    wishlistChecker.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls).toHaveLength(1);

    await wishlist.remove('wsh_1');
    hold.open();
    await advance(wishlistChecker, 10 * SECOND);

    const wishes = wishlist.snapshot().list.wishes;
    expect(wishes.map((wish) => wish.text)).toEqual(['bread']);
    expect(wishes[0]?.answer).toMatchObject({ adId: 'ad_1', itemIds: ['itm_2'] });
    expect(fake.calls).toHaveLength(1);
    wishlistChecker.stop();
  });

  it('after recordAnswers no further call is made', async () => {
    const fake = new FakeChecker();
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await wishlist.add('hummus');
    await bogo.replace(anAd());
    const saved = vi.fn();
    wishlist.onChanged(saved);
    wishlistChecker.start();
    await wishlistChecker.idle();
    expect(fake.calls).toHaveLength(1);
    // The answer was saved, which told the checker the wishlist changed.
    expect(saved).toHaveBeenCalledTimes(1);

    await advance(wishlistChecker, 10 * MINUTE);

    expect(fake.calls).toHaveLength(1);
    expect(saved).toHaveBeenCalledTimes(1); // nothing was saved again either
    wishlistChecker.stop();
  });

  it('failed tries wait 1, 5, 15 and 60 minutes, then recordGaveUp is called once', async () => {
    const fake = new FakeChecker(() => {
      throw new BogoCallFailedError('no', 'other');
    });
    const lines: string[] = [];
    const { bogo, wishlist, wishlistChecker } = await setup(fake, (line) => lines.push(line));
    const gaveUp = vi.spyOn(wishlist, 'recordGaveUp');
    await wishlist.add('hummus');
    await bogo.replace(anAd());
    wishlistChecker.start();
    await wishlistChecker.idle();
    expect(fake.calls).toHaveLength(1); // at 0 minutes

    // The next tries are due 1, 5, 15 and 60 minutes after each failure: at 1, 6, 21 and 81.
    const dueAfter = [1, 6, 21, 81];
    let at = 0;
    for (const [index, minute] of dueAfter.entries()) {
      await advance(wishlistChecker, (minute - at) * MINUTE - SECOND);
      expect(fake.calls).toHaveLength(index + 1); // not yet
      await advance(wishlistChecker, SECOND);
      expect(fake.calls).toHaveLength(index + 2);
      at = minute;
    }

    expect(gaveUp).toHaveBeenCalledTimes(1);
    expect(gaveUp).toHaveBeenCalledWith('ad_1');
    expect(wishlist.snapshot().list.gaveUpAdId).toBe('ad_1');

    await advance(wishlistChecker, 3 * 60 * MINUTE);
    expect(fake.calls).toHaveLength(5);
    expect(gaveUp).toHaveBeenCalledTimes(1);
    expect(lines.some((line) => line.includes('gave up'))).toBe(true);
    wishlistChecker.stop();
  });

  it('after giving up, a new wish starts again and an unchanged list does not', async () => {
    const fake = new FakeChecker((callNumber) => {
      if (callNumber <= 5) throw new BogoUnavailableError('down', '529 OverloadedError');
      return [];
    });
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await wishlist.add('hummus');
    await bogo.replace(anAd());
    wishlistChecker.start();
    await advance(wishlistChecker, 90 * MINUTE);
    expect(fake.calls).toHaveLength(5);
    expect(wishlist.snapshot().list.gaveUpAdId).toBe('ad_1');

    // Nothing new for hours: nothing is tried, though the wish still has no answer.
    await advance(wishlistChecker, 4 * 60 * MINUTE);
    expect(fake.calls).toHaveLength(5);

    await wishlist.add('chips');
    await advance(wishlistChecker, 5 * SECOND);

    expect(fake.calls).toHaveLength(6);
    expect(fake.calls[5]?.wishes).toEqual(['hummus', 'chips']);
    expect(wishlist.snapshot().list.gaveUpAdId).toBe('');
    wishlistChecker.stop();
  });

  it('a new ad starts the tries again after giving up', async () => {
    const fake = new FakeChecker((callNumber) => {
      if (callNumber <= 5) throw new BogoCallFailedError('no', 'other');
      return [];
    });
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await wishlist.add('hummus');
    await bogo.replace(anAd('ad_1'));
    wishlistChecker.start();
    await advance(wishlistChecker, 90 * MINUTE);
    expect(fake.calls).toHaveLength(5);

    await bogo.replace(anAd('ad_2'));
    await wishlistChecker.idle();

    expect(fake.calls).toHaveLength(6);
    expect(wishNamed(wishlist, 'hummus')?.answer?.adId).toBe('ad_2');
    wishlistChecker.stop();
  });

  it('a checker that throws a plain Error never escapes and logs its name only', async () => {
    const lines: string[] = [];
    const fake = new FakeChecker(() => {
      throw new TypeError('secret wish text: hummus');
    });
    const { bogo, wishlist, wishlistChecker } = await setup(fake, (line) => lines.push(line));
    await wishlist.add('hummus');
    await bogo.replace(anAd());

    wishlistChecker.start();
    await expect(wishlistChecker.idle()).resolves.toBeUndefined();
    await advance(wishlistChecker, 2 * MINUTE);

    expect(lines.length).toBeGreaterThan(0);
    expect(lines.some((line) => line.includes('TypeError'))).toBe(true);
    for (const line of lines) {
      expect(line).not.toContain('hummus');
      expect(line).not.toContain('secret');
    }
    wishlistChecker.stop();
  });

  it('a failure logs the reason of an unavailable error, never a wish', async () => {
    const lines: string[] = [];
    const fake = new FakeChecker(() => {
      throw new BogoUnavailableError('Claude refused hummus', '401 AuthenticationError');
    });
    const { bogo, wishlist, wishlistChecker } = await setup(fake, (line) => lines.push(line));
    await wishlist.add('hummus');
    await bogo.replace(anAd());
    wishlistChecker.start();
    await wishlistChecker.idle();

    expect(lines.some((line) => line.includes('401 AuthenticationError'))).toBe(true);
    for (const line of lines) expect(line).not.toContain('hummus');
    wishlistChecker.stop();
  });

  it('stop() ends the timers and an answer still in flight is not saved', async () => {
    const hold = gate();
    const fake = new FakeChecker(async () => {
      await hold.opened;
      return [{ wish: 0, items: [0] }];
    });
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await wishlist.add('hummus');
    await bogo.replace(anAd());
    wishlistChecker.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls).toHaveLength(1);

    wishlistChecker.stop();
    expect(vi.getTimerCount()).toBe(0);
    hold.open();
    await wishlistChecker.idle();

    expect(wishNamed(wishlist, 'hummus')?.answer).toBeNull();

    // Nothing starts again after stop, whatever changes.
    await wishlist.add('chips');
    await advance(wishlistChecker, 10 * MINUTE);
    expect(fake.calls).toHaveLength(1);
  });

  it('stop() also ends a quiet wait that has begun', async () => {
    const fake = new FakeChecker(() => []);
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await bogo.replace(anAd());
    wishlistChecker.start();
    await wishlistChecker.idle();
    await wishlist.add('hummus');
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    wishlistChecker.stop();

    expect(vi.getTimerCount()).toBe(0);
    await advance(wishlistChecker, 10 * MINUTE);
    expect(fake.calls).toHaveLength(0);
  });

  it('only one call is in flight at a time', async () => {
    const fake = new FakeChecker(() => []);
    const { bogo, wishlist, wishlistChecker } = await setup(fake);
    await bogo.replace(anAd());
    wishlistChecker.start();
    for (let n = 1; n <= 5; n += 1) {
      await wishlist.add(`wish ${n}`);
      await bogo.replace(anAd(`ad_${n}`));
    }
    await advance(wishlistChecker, 10 * SECOND);

    expect(fake.maxInFlight).toBe(1);
    wishlistChecker.stop();
  });
});
