import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newAd, type BogoAd } from '../domain/bogo';
import type { Command } from '../domain/commands';
import { addCommand, consumeCommand, NOW, prd, stk } from '../domain/test-helpers';
import { BogoMatcher } from './bogo-matcher';
import { BogoCallFailedError, BogoUnavailableError } from './bogo-reader';
import type { MatchItem, MatchProduct, StockMatcher } from './bogo-reader';
import { BogoService } from './bogo-service';
import { MemoryBogoStore } from './bogo-store';
import { PantryService } from './service';
import { MemoryStore } from './store';

const SECOND = 1000;
const MINUTE = 60_000;

type Answer = Array<{ item: number; same: number[]; similar: number[] }>;

interface Call {
  items: readonly MatchItem[];
  products: readonly MatchProduct[];
}

/** Records every call and how many were in flight at once; the answer comes from a function. */
class FakeMatcher implements StockMatcher {
  calls: Call[] = [];
  inFlight = 0;
  maxInFlight = 0;

  constructor(
    // By default, the first item is the same as the first product.
    private answer: (callNumber: number, call: Call) => Answer | Promise<Answer> = () => [
      { item: 0, same: [0], similar: [] },
    ],
  ) {}

  async match(items: readonly MatchItem[], products: readonly MatchProduct[]): Promise<Answer> {
    const call = { items, products };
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

/** An ad of Publix Hummus and Baguette. Two ads made here share item ids, on purpose. */
function anAd(adId = 'ad_1', validTo = '2026-12-15'): BogoAd {
  let next = 0;
  return newAd(
    [
      { name: 'Publix Hummus', details: '8 oz', savings: '', group: 'Deli', page: 1 },
      { name: 'Baguette', details: '', savings: '', group: 'Bakery', page: 1 },
    ],
    { storeName: 'Coweta Crossroads', validFrom: '2026-12-09', validTo },
    { adId, newItemId: () => `itm_${++next}` },
    '2026-12-09T10:00:00.000Z',
  );
}

function addProduct(n: number, name: string, extra: Record<string, unknown> = {}, quantity = 1) {
  return addCommand(n, { product: { newProduct: { name, ...extra } }, quantity });
}

async function setup(matcher: StockMatcher, log: (line: string) => void = () => undefined) {
  const pantry = new PantryService(new MemoryStore(), () => new Date(NOW), 'UTC');
  await pantry.init();
  const bogo = new BogoService(
    new MemoryBogoStore(),
    () => new Date(),
    () => undefined,
  );
  await bogo.init();
  const bogoMatcher = new BogoMatcher({ bogo, pantry, matcher, now: () => Date.now(), log });
  return { pantry, bogo, bogoMatcher };
}

/** Lets timers and the microtasks they start run, then waits for any run in flight. */
async function advance(bogoMatcher: BogoMatcher, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await bogoMatcher.idle();
}

const itemOf = (ad: BogoAd | null, n: number) => ad?.items[n - 1];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('BogoMatcher', () => {
  it('a saved ad is matched without anyone asking', async () => {
    const fake = new FakeMatcher();
    const { pantry, bogo, bogoMatcher } = await setup(fake);
    await pantry.execute(addProduct(1, 'Classic Hummus', { brand: 'Publix' }));
    bogoMatcher.start();
    await bogoMatcher.idle();
    expect(fake.calls).toHaveLength(0); // no ad yet, so nothing to do

    await bogo.replace(anAd());
    await bogoMatcher.idle();

    expect(fake.calls).toHaveLength(1);
    const ad = bogo.current();
    expect(ad?.matchedAt).not.toBe('');
    expect(itemOf(ad, 1)?.sameProductIds).toEqual([prd(1)]);
    expect(itemOf(ad, 2)?.sameProductIds).toEqual([]);
    expect(ad?.matchSeenProductIds).toEqual([prd(1)]);
    bogoMatcher.stop();
  });

  it('an ad that was saved before the start is matched at the start', async () => {
    const fake = new FakeMatcher();
    const { pantry, bogo, bogoMatcher } = await setup(fake);
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await bogo.replace(anAd());

    bogoMatcher.start();
    await bogoMatcher.idle();

    expect(fake.calls).toHaveLength(1);
    expect(bogo.current()?.matchedAt).not.toBe('');
    bogoMatcher.stop();
  });

  it('only products with stock are sent, with their name, brand, variant and size', async () => {
    const fake = new FakeMatcher(() => []);
    const { pantry, bogo, bogoMatcher } = await setup(fake);
    await pantry.execute(
      addProduct(1, 'Classic Hummus', {
        brand: 'Publix',
        variant: 'Original',
        netQuantity: 10,
        netUnit: 'oz',
      }),
    );
    await pantry.execute(addProduct(2, 'Spaghetti'));
    await pantry.execute(addProduct(3, 'Used-up soup'));
    await pantry.execute(consumeCommand(4, stk(3), 1)); // all of it used: no package left
    await bogo.replace(anAd());

    bogoMatcher.start();
    await bogoMatcher.idle();

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.products).toEqual([
      { name: 'Classic Hummus', brand: 'Publix', variant: 'Original', size: '10 oz' },
      { name: 'Spaghetti', brand: '', variant: '', size: '' },
    ]);
    expect(fake.calls[0]?.items).toEqual([
      { name: 'Publix Hummus', details: '8 oz' },
      { name: 'Baguette', details: '' },
    ]);
    // Every product sent is recorded as seen, matched or not; the used-up one is not.
    expect(bogo.current()?.matchSeenProductIds).toEqual([prd(1), prd(2)]);
    bogoMatcher.stop();
  });

  it('with nothing in stock the matcher is not asked, and the ad is still marked as matched', async () => {
    const fake = new FakeMatcher();
    const { pantry, bogo, bogoMatcher } = await setup(fake);
    await bogo.replace(anAd());

    bogoMatcher.start();
    await bogoMatcher.idle();

    expect(fake.calls).toHaveLength(0);
    expect(bogo.current()?.matchedAt).not.toBe('');
    expect(bogo.current()?.matchSeenProductIds).toEqual([]);

    // The first product that arrives is looked at like any other.
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await advance(bogoMatcher, 30 * SECOND);
    expect(fake.calls).toHaveLength(1);
    bogoMatcher.stop();
  });

  it('a burst of ten adds leads to one run 30 seconds after the last', async () => {
    const fake = new FakeMatcher(() => []);
    const { pantry, bogo, bogoMatcher } = await setup(fake);
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await bogo.replace(anAd());
    bogoMatcher.start();
    await bogoMatcher.idle();
    expect(fake.calls).toHaveLength(1);

    for (let n = 2; n <= 11; n += 1) {
      await vi.advanceTimersByTimeAsync(SECOND);
      await pantry.execute(addProduct(n, `Product ${n}`));
    }
    // 29 seconds after the last add: still waiting.
    await advance(bogoMatcher, 29 * SECOND);
    expect(fake.calls).toHaveLength(1);

    await advance(bogoMatcher, SECOND);
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1]?.products).toHaveLength(11);
    bogoMatcher.stop();
  });

  it('the 60 second tick does not cut the wait after a pantry change short', async () => {
    const fake = new FakeMatcher(() => []);
    const { pantry, bogo, bogoMatcher } = await setup(fake);
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await bogo.replace(anAd());
    bogoMatcher.start();
    await bogoMatcher.idle();

    // Changes keep coming, 20 seconds apart, across a tick: the wait restarts each time.
    for (let n = 2; n <= 6; n += 1) {
      await vi.advanceTimersByTimeAsync(20 * SECOND);
      await pantry.execute(addProduct(n, `Product ${n}`));
    }
    await bogoMatcher.idle();
    expect(fake.calls).toHaveLength(1);

    await advance(bogoMatcher, 30 * SECOND);
    expect(fake.calls).toHaveLength(2);
    bogoMatcher.stop();
  });

  it('a product that gains stock later triggers a re-match, and marks survive it', async () => {
    const fake = new FakeMatcher((callNumber) =>
      callNumber === 1
        ? [{ item: 0, same: [0], similar: [] }]
        : [{ item: 0, same: [0, 1], similar: [] }],
    );
    const { pantry, bogo, bogoMatcher } = await setup(fake);
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await bogo.replace(anAd());
    bogoMatcher.start();
    await bogoMatcher.idle();

    const first = bogo.current();
    await bogo.mark(first?.id ?? '', itemOf(first, 1)?.id ?? '', { toBuy: true });
    await bogoMatcher.idle();
    await bogo.mark(first?.id ?? '', itemOf(first, 2)?.id ?? '', { toBuy: true, bought: true });
    await bogoMatcher.idle();
    expect(fake.calls).toHaveLength(1); // marking does not ask again

    await pantry.execute(addProduct(2, 'Garden Hummus'));
    await advance(bogoMatcher, 30 * SECOND);

    expect(fake.calls).toHaveLength(2);
    const ad = bogo.current();
    expect(itemOf(ad, 1)?.sameProductIds).toEqual([prd(1), prd(2)]);
    expect(ad?.matchSeenProductIds).toEqual([prd(1), prd(2)]);
    expect(itemOf(ad, 1)?.toBuyAt).not.toBe('');
    expect(itemOf(ad, 2)).toMatchObject({ bought: true });
    expect(itemOf(ad, 2)?.toBuyAt).not.toBe('');
    bogoMatcher.stop();
  });

  it('more of a product already seen does not trigger another run', async () => {
    const fake = new FakeMatcher();
    const { pantry, bogo, bogoMatcher } = await setup(fake);
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await bogo.replace(anAd());
    bogoMatcher.start();
    await bogoMatcher.idle();

    // Another pack of the same product is not a product that was not seen.
    await pantry.execute(addCommand(2, { product: { productId: prd(1) }, quantity: 1 }));
    await advance(bogoMatcher, 10 * MINUTE);

    expect(fake.calls).toHaveLength(1);
    bogoMatcher.stop();
  });

  it('nothing runs for an ad that has ended', async () => {
    const fake = new FakeMatcher();
    const { pantry, bogo, bogoMatcher } = await setup(fake);
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    // The household's date in these tests is 2026-12-08, so an ad that ran to 2026-12-01 is over.
    await bogo.replace(anAd('ad_old', '2026-12-01'));

    bogoMatcher.start();
    await advance(bogoMatcher, 10 * MINUTE);
    await pantry.execute(addProduct(2, 'Spaghetti'));
    await advance(bogoMatcher, 10 * MINUTE);

    expect(fake.calls).toHaveLength(0);
    expect(bogo.current()?.matchedAt).toBe('');
    bogoMatcher.stop();
  });

  it('never two runs at once, and an event during a run is looked at when it ends', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = new FakeMatcher(async (callNumber) => {
      if (callNumber === 1) await held;
      return [];
    });
    const { pantry, bogo, bogoMatcher } = await setup(fake);
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await bogo.replace(anAd('ad_1'));
    bogoMatcher.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls).toHaveLength(1);
    expect(fake.inFlight).toBe(1);

    // While the first call is out: a new ad, a pantry change, and two ticks.
    await bogo.replace(anAd('ad_2'));
    await pantry.execute(addProduct(2, 'Spaghetti'));
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(fake.calls).toHaveLength(1);
    expect(fake.maxInFlight).toBe(1);

    release();
    await bogoMatcher.idle();

    expect(fake.maxInFlight).toBe(1);
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1]?.products).toHaveLength(2);
    expect(bogo.current()?.id).toBe('ad_2');
    expect(bogo.current()?.matchSeenProductIds).toEqual([prd(1), prd(2)]);
    bogoMatcher.stop();
  });

  it("an ad replaced during a run gets none of the old run's matches", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = new FakeMatcher(async (callNumber) => {
      if (callNumber === 1) {
        await held;
        // Item 1 of the old ad. The new ad has an item with the same id.
        return [{ item: 0, same: [0], similar: [] }];
      }
      throw new BogoCallFailedError('no answer', 'other');
    });
    const { pantry, bogo, bogoMatcher } = await setup(fake);
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await bogo.replace(anAd('ad_1'));
    bogoMatcher.start();
    await vi.advanceTimersByTimeAsync(0);

    await bogo.replace(anAd('ad_2'));
    release();
    await bogoMatcher.idle();

    const ad = bogo.current();
    expect(ad?.id).toBe('ad_2');
    expect(itemOf(ad, 1)?.id).toBe('itm_1');
    expect(itemOf(ad, 1)?.sameProductIds).toEqual([]);
    expect(ad?.matchedAt).toBe('');
    expect(ad?.matchSeenProductIds).toEqual([]);
    bogoMatcher.stop();
  });

  it('waits 1, 5, 15 and 60 minutes after failures and gives up after the fifth, recording it', async () => {
    const lines: string[] = [];
    const fake = new FakeMatcher(() => {
      throw new BogoCallFailedError('no good', 'other');
    });
    const { pantry, bogo, bogoMatcher } = await setup(fake, (line) => lines.push(line));
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await bogo.replace(anAd());

    bogoMatcher.start();
    await bogoMatcher.idle();
    expect(fake.calls).toHaveLength(1);

    // Each wait is checked from the moment of the failure: nothing just before, a try at the end.
    let elapsed = 0;
    for (const [wait, callsAfter] of [
      [1, 2],
      [5, 3],
      [15, 4],
      [60, 5],
    ] as const) {
      await advance(bogoMatcher, wait * MINUTE - SECOND);
      expect(fake.calls).toHaveLength(callsAfter - 1);
      await advance(bogoMatcher, SECOND);
      expect(fake.calls).toHaveLength(callsAfter);
      elapsed += wait;
    }
    expect(elapsed).toBe(81);

    expect(bogo.current()?.matchGaveUp).toBe(true);
    expect(bogo.current()?.matchedAt).toBe('');
    expect(lines.filter((line) => line.includes('gave up'))).toHaveLength(1);

    // No more runs, however long it is left.
    await advance(bogoMatcher, 3 * 60 * MINUTE);
    expect(fake.calls).toHaveLength(5);
    bogoMatcher.stop();
  });

  it('an unavailable matcher counts as a try, and only its reason is logged', async () => {
    const lines: string[] = [];
    const fake = new FakeMatcher(() => {
      throw new BogoUnavailableError('key sk-ant-secret rejected', '401 AuthenticationError');
    });
    const { pantry, bogo, bogoMatcher } = await setup(fake, (line) => lines.push(line));
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await bogo.replace(anAd());

    bogoMatcher.start();
    await bogoMatcher.idle();
    await advance(bogoMatcher, MINUTE);

    expect(fake.calls).toHaveLength(2);
    expect(lines.join('\n')).toContain('401 AuthenticationError');
    expect(lines.join('\n')).not.toContain('sk-ant-secret');
    bogoMatcher.stop();
  });

  it('after a success the earlier failures are forgotten', async () => {
    // Calls 1 and 3 fail, calls 2 and 4 work.
    const fake = new FakeMatcher((callNumber) => {
      if (callNumber % 2 === 1) throw new BogoCallFailedError('no good', 'other');
      return [];
    });
    const { pantry, bogo, bogoMatcher } = await setup(fake);
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await bogo.replace(anAd());

    bogoMatcher.start();
    await advance(bogoMatcher, MINUTE); // try 1 failed, the retry after one minute worked
    expect(fake.calls).toHaveLength(2);
    expect(bogo.current()?.matchedAt).not.toBe('');

    // A failure now is the first of a new run of failures, so its wait is one minute, not five.
    await pantry.execute(addProduct(2, 'Spaghetti'));
    await advance(bogoMatcher, 30 * SECOND);
    expect(fake.calls).toHaveLength(3);
    await advance(bogoMatcher, 2 * MINUTE);
    expect(fake.calls).toHaveLength(4);
    expect(bogo.current()?.matchSeenProductIds).toEqual([prd(1), prd(2)]);
    bogoMatcher.stop();
  });

  it('after giving up, a new product with stock starts again', async () => {
    let working = false;
    const fake = new FakeMatcher(() => {
      if (!working) throw new BogoCallFailedError('no good', 'other');
      return [{ item: 0, same: [0], similar: [] }];
    });
    const { pantry, bogo, bogoMatcher } = await setup(fake);
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await bogo.replace(anAd());
    bogoMatcher.start();
    await advance(bogoMatcher, 90 * MINUTE);
    expect(fake.calls).toHaveLength(5);
    expect(bogo.current()?.matchGaveUp).toBe(true);

    // The same stock again, a change that adds nothing new: still no run.
    await pantry.execute(addProduct(2, 'Spaghetti'));
    await pantry.execute(consumeCommand(3, stk(2), 1));
    await advance(bogoMatcher, 3 * MINUTE);
    expect(fake.calls).toHaveLength(5);

    working = true;
    await pantry.execute(addProduct(4, 'Garden Hummus'));
    await advance(bogoMatcher, 30 * SECOND);

    expect(fake.calls).toHaveLength(6);
    expect(bogo.current()?.matchGaveUp).toBe(false);
    expect(bogo.current()?.matchedAt).not.toBe('');
    bogoMatcher.stop();
  });

  it('after giving up, a new ad starts again', async () => {
    let working = false;
    const fake = new FakeMatcher(() => {
      if (!working) throw new BogoCallFailedError('no good', 'other');
      return [];
    });
    const { pantry, bogo, bogoMatcher } = await setup(fake);
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await bogo.replace(anAd('ad_1'));
    bogoMatcher.start();
    await advance(bogoMatcher, 90 * MINUTE);
    expect(fake.calls).toHaveLength(5);

    working = true;
    await bogo.replace(anAd('ad_2'));
    await bogoMatcher.idle();

    expect(fake.calls).toHaveLength(6);
    expect(bogo.current()?.matchedAt).not.toBe('');
    bogoMatcher.stop();
  });

  it('a throwing matcher or service never escapes start or a listener', async () => {
    const lines: string[] = [];
    // A matcher that throws at once instead of returning a rejected promise.
    const sync: StockMatcher = {
      match: () => {
        throw new TypeError('sync boom');
      },
    };
    const { pantry, bogo, bogoMatcher } = await setup(sync, (line) => lines.push(line));
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await bogo.replace(anAd());
    expect(() => bogoMatcher.start()).not.toThrow();
    await bogoMatcher.idle();
    await advance(bogoMatcher, MINUTE);
    expect(lines.join('\n')).toContain('TypeError');
    bogoMatcher.stop();

    // A service that fails to read the ad, with the two listeners captured to be called by hand.
    const listeners: Array<(arg: never) => unknown> = [];
    const brokenBogo = {
      current: () => {
        throw new Error('file gone');
      },
      recordMatches: () => Promise.reject(new Error('nope')),
      recordMatchGaveUp: () => Promise.reject(new Error('nope')),
      onChanged: (listener: (ad: BogoAd) => void) => listeners.push(listener),
    };
    const brokenPantry = {
      snapshot: () => {
        throw new Error('no state');
      },
      onCommitted: (listener: (command: Command) => void) => listeners.push(listener),
    };
    const broken = new BogoMatcher({
      bogo: brokenBogo,
      pantry: brokenPantry,
      matcher: new FakeMatcher(),
      now: () => Date.now(),
      log: (line) => lines.push(line),
    });
    expect(() => broken.start()).not.toThrow();
    expect(listeners).toHaveLength(2);
    for (const listener of listeners) {
      // Synchronous and quiet: nothing thrown, and no promise for the service to lose.
      expect(listener(anAd() as never)).toBeUndefined();
    }
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    await broken.idle();
    broken.stop();
    expect(lines.join('\n')).toContain('stopped early');
  });

  it('a failed save counts as a try and does not escape', async () => {
    const lines: string[] = [];
    const fake = new FakeMatcher();
    const { pantry, bogo, bogoMatcher } = await setup(fake, (line) => lines.push(line));
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await bogo.replace(anAd());
    const real = bogo.recordMatches.bind(bogo);
    let failures = 1;
    vi.spyOn(bogo, 'recordMatches').mockImplementation((...args) => {
      if (failures > 0) {
        failures -= 1;
        return Promise.reject(new Error('disk full'));
      }
      return real(...args);
    });

    bogoMatcher.start();
    await bogoMatcher.idle();
    expect(lines.join('\n')).toContain('try 1 of 5 failed');
    expect(bogo.current()?.matchedAt).toBe('');

    await advance(bogoMatcher, MINUTE);
    expect(bogo.current()?.matchedAt).not.toBe('');
    bogoMatcher.stop();
  });

  it('stop leaves no timer, starts no call, and a call already on its way is not saved', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = new FakeMatcher(async () => {
      await held;
      return [{ item: 0, same: [0], similar: [] }];
    });
    const { pantry, bogo, bogoMatcher } = await setup(fake);
    await pantry.execute(addProduct(1, 'Classic Hummus'));
    await bogo.replace(anAd());
    bogoMatcher.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls).toHaveLength(1);

    await pantry.execute(addProduct(2, 'Spaghetti')); // arms the 30 second wait
    bogoMatcher.stop();
    expect(vi.getTimerCount()).toBe(0);

    release();
    await bogoMatcher.idle();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);

    expect(fake.calls).toHaveLength(1);
    expect(bogo.current()?.matchedAt).toBe('');
  });
});
