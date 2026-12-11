import { describe, expect, it, vi } from 'vitest';
import { newAd, type BogoAd, type FoundItem } from '../domain/bogo';
import { addCommand, NOW } from '../domain/test-helpers';
import { BogoReadings, ReadingError, type ReadingErrorCode } from './bogo-readings';
import {
  BogoCallFailedError,
  BogoUnavailableError,
  type PageContext,
  type PageReader,
  type PageReading,
} from './bogo-reader';
import { BogoService } from './bogo-service';
import { MemoryBogoStore } from './bogo-store';
import { PantryService } from './service';
import { MemoryStore } from './store';

const MINUTE = 60_000;
const JPEG = Buffer.from('not really a picture');
const DETAILS = { validFrom: '2026-12-09', validTo: '2026-12-15', storeName: 'Coweta Crossroads' };

function found(name: string, details = ''): FoundItem {
  return { name, details, savings: 'Buy 1 Get 1 Free', group: 'Deli' };
}

function pageReading(
  items: FoundItem[],
  extra: Partial<Omit<PageReading, 'items'>> = {},
): PageReading {
  return { validFrom: null, validTo: null, storeName: null, items, ...extra };
}

type Outcome = () => PageReading | Promise<PageReading>;

const ok =
  (items: FoundItem[], extra: Partial<Omit<PageReading, 'items'>> = {}): Outcome =>
  () =>
    pageReading(items, extra);
const failure =
  (kind: 'request' | 'other'): Outcome =>
  () => {
    throw new BogoCallFailedError('could not read the page', kind);
  };
const unavailable: Outcome = () => {
  throw new BogoUnavailableError('Claude is not reachable', '503 InternalServerError');
};

/** A promise the test settles by hand, to hold a reader call open. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Lets every promise that can move, move. Real timers: nothing here waits on the clock. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Answers from a script, then reads one item named after the page. Records every call. */
class ScriptedReader implements PageReader {
  calls: Array<{ jpeg: Buffer; context: PageContext }> = [];
  inFlight = 0;
  maxInFlight = 0;
  private outcomes: Outcome[] = [];

  /** The next calls get these answers, in order. */
  script(...outcomes: Outcome[]): void {
    this.outcomes.push(...outcomes);
  }

  async read(jpeg: Buffer, context: PageContext): Promise<PageReading> {
    this.calls.push({ jpeg, context });
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      const outcome = this.outcomes.shift();
      return outcome ? await outcome() : pageReading([found(`Item on page ${context.page}`)]);
    } finally {
      this.inFlight -= 1;
    }
  }
}

async function setup() {
  const reader = new ScriptedReader();
  const pantry = new PantryService(new MemoryStore(), () => new Date(NOW), 'UTC');
  await pantry.init();
  const bogoStore = new MemoryBogoStore();
  const bogo = new BogoService(
    bogoStore,
    () => new Date(NOW),
    () => undefined,
  );
  await bogo.init();
  let now = Date.parse(NOW);
  let ids = 0;
  const readings = new BogoReadings({
    reader,
    bogo,
    pantry,
    now: () => now,
    newId: () => `id_${++ids}`,
  });
  return {
    reader,
    pantry,
    bogo,
    readings,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

/** The code a rejected call carries; fails if it did not reject with a ReadingError. */
async function codeOf(promise: Promise<unknown>): Promise<ReadingErrorCode> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ReadingError);
  return (error as ReadingError).code;
}

describe('BogoReadings: reading pages', () => {
  it('two pages read in any order give one summary, with the dates from the lower page', async () => {
    const { readings, reader } = await setup();
    reader.script(
      ok([found('Hummus')], {
        validFrom: '2026-12-09',
        validTo: '2026-12-15',
        storeName: 'Page 3 store',
      }),
      ok([found('Baguette'), found('Bagels')], {
        validFrom: '2026-12-08',
        validTo: '2026-12-14',
        storeName: 'Page 2 store',
      }),
    );
    const { readingId } = readings.start();

    const afterThree = await readings.readPage(readingId, 3, JPEG);
    expect(afterThree).toEqual({
      readingId,
      pagesRead: [3],
      itemCount: 1,
      validFrom: '2026-12-09',
      validTo: '2026-12-15',
      storeName: 'Page 3 store',
    });

    const afterTwo = await readings.readPage(readingId, 2, JPEG);
    expect(afterTwo).toEqual({
      readingId,
      pagesRead: [2, 3],
      itemCount: 3,
      validFrom: '2026-12-08',
      validTo: '2026-12-14',
      storeName: 'Page 2 store',
    });
  });

  it('takes each detail from the lowest page that shows it', async () => {
    const { readings, reader } = await setup();
    reader.script(
      ok([found('A')]),
      ok([found('B')], { validTo: '2026-12-14' }),
      ok([found('C')], { validFrom: '2026-12-09', validTo: '2026-12-15', storeName: 'Store' }),
    );
    const { readingId } = readings.start();
    await readings.readPage(readingId, 1, JPEG);
    await readings.readPage(readingId, 2, JPEG);
    const summary = await readings.readPage(readingId, 3, JPEG);

    expect(summary).toMatchObject({
      validFrom: '2026-12-09',
      validTo: '2026-12-14',
      storeName: 'Store',
    });
  });

  it('starts with an empty summary', async () => {
    const { readings } = await setup();
    expect(readings.start()).toEqual({
      readingId: expect.any(String),
      pagesRead: [],
      itemCount: 0,
      validFrom: null,
      validTo: null,
      storeName: null,
    });
  });

  it('counts items after merging the same item shown on two pages', async () => {
    const { readings, reader } = await setup();
    reader.script(ok([found('Hummus', '8 oz')]), ok([found('hummus', '8 OZ'), found('Bagels')]));
    const { readingId } = readings.start();
    await readings.readPage(readingId, 1, JPEG);
    const summary = await readings.readPage(readingId, 2, JPEG);
    expect(summary.itemCount).toBe(2);
  });

  it('tells the reader the page, the pantry groups and the household date', async () => {
    const { readings, reader, pantry } = await setup();
    await pantry.execute(
      addCommand(1, { product: { newProduct: { name: 'Chickpeas', category: 'Canned beans' } } }),
    );
    const { readingId } = readings.start();
    await readings.readPage(readingId, 7, JPEG);

    expect(reader.calls).toHaveLength(1);
    expect(reader.calls[0]?.jpeg).toBe(JPEG);
    expect(reader.calls[0]?.context.page).toBe(7);
    expect(reader.calls[0]?.context.today).toBe('2026-12-08');
    expect(reader.calls[0]?.context.groups).toContain('Canned beans');
    expect(reader.calls[0]?.context.groups).toContain('Deli');
  });

  it('reading a page again replaces its items', async () => {
    const { readings, reader, bogo } = await setup();
    reader.script(
      ok([found('Old one'), found('Old two')]),
      ok([found('New one')], { storeName: 'Second look' }),
    );
    const { readingId } = readings.start();
    const first = await readings.readPage(readingId, 1, JPEG);
    expect(first.itemCount).toBe(2);

    const second = await readings.readPage(readingId, 1, JPEG);
    expect(second.pagesRead).toEqual([1]);
    expect(second.itemCount).toBe(1);
    expect(second.storeName).toBe('Second look');

    const ad = await readings.finish(readingId, DETAILS);
    expect(ad.items.map((item) => item.name)).toEqual(['New one']);
    expect(bogo.current()?.items).toHaveLength(1);
  });

  it('page 0, page 41 and a 41st page are too_many_pages and call nothing', async () => {
    const { readings, reader } = await setup();
    const { readingId } = readings.start();

    expect(await codeOf(readings.readPage(readingId, 0, JPEG))).toBe('too_many_pages');
    expect(await codeOf(readings.readPage(readingId, 41, JPEG))).toBe('too_many_pages');
    expect(await codeOf(readings.readPage(readingId, -1, JPEG))).toBe('too_many_pages');
    expect(await codeOf(readings.readPage(readingId, 2.5, JPEG))).toBe('too_many_pages');
    expect(await codeOf(readings.readPage(readingId, Number.NaN, JPEG))).toBe('too_many_pages');
    expect(reader.calls).toHaveLength(0);

    // The ceiling itself is fine.
    const summary = await readings.readPage(readingId, 40, JPEG);
    expect(summary.pagesRead).toEqual([40]);
  });
});

describe('BogoReadings: calls to the reader', () => {
  it('never more than three reader calls at once; the fourth waits and then runs', async () => {
    const { readings, reader } = await setup();
    const gates = [1, 2, 3, 4].map(() => deferred<PageReading>());
    reader.script(...gates.map((gate) => () => gate.promise));
    const { readingId } = readings.start();

    const reads = [1, 2, 3, 4].map((page) => readings.readPage(readingId, page, JPEG));
    await settle();
    expect(reader.calls).toHaveLength(3);
    expect(reader.inFlight).toBe(3);

    // One finishes; the fourth takes its place.
    gates[0]?.resolve(pageReading([found('One')]));
    await settle();
    expect(reader.calls).toHaveLength(4);
    expect(reader.inFlight).toBe(3);

    for (const gate of gates.slice(1)) gate.resolve(pageReading([found('More')]));
    const summaries = await Promise.all(reads);
    expect(summaries[3]?.pagesRead).toEqual([1, 2, 3, 4]);
    expect(reader.maxInFlight).toBe(3);
  });

  it('frees the slot when a call fails, so the next one is not stuck', async () => {
    const { readings, reader } = await setup();
    const firstFails = deferred<void>();
    const others = [deferred<PageReading>(), deferred<PageReading>()];
    reader.script(
      async () => {
        await firstFails.promise;
        throw new BogoCallFailedError('could not read the page', 'other');
      },
      ...others.map((gate) => () => gate.promise),
    );
    const { readingId } = readings.start();
    const reads = [1, 2, 3, 4].map((page) => readings.readPage(readingId, page, JPEG));
    const settled = Promise.allSettled(reads);
    await settle();
    expect(reader.calls).toHaveLength(3);

    // The first call fails; page 4 must now get its turn.
    firstFails.resolve();
    await settle();
    expect(reader.calls).toHaveLength(4);

    for (const gate of others) gate.resolve(pageReading([]));
    const results = await settled;
    expect(results.map((result) => result.status)).toEqual([
      'rejected',
      'fulfilled',
      'fulfilled',
      'fulfilled',
    ]);
  });

  it('a page that fails three times is page_failed each time, and page_tries_used on the fourth without a call', async () => {
    const { readings, reader } = await setup();
    reader.script(failure('other'), failure('other'), failure('other'));
    const { readingId } = readings.start();

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect(await codeOf(readings.readPage(readingId, 5, JPEG))).toBe('page_failed');
    }
    expect(reader.calls).toHaveLength(3);

    expect(await codeOf(readings.readPage(readingId, 5, JPEG))).toBe('page_tries_used');
    expect(reader.calls).toHaveLength(3);

    // Other pages are not affected.
    const summary = await readings.readPage(readingId, 6, JPEG);
    expect(summary.pagesRead).toEqual([6]);
  });

  it('a page that is read fine is still refused after six calls, without a call to the reader (F30)', async () => {
    const { readings, reader } = await setup();
    const { readingId } = readings.start();

    // The same page sent again and again, as a stuck retry loop or a second device would.
    for (let call = 1; call <= 6; call += 1) {
      await readings.readPage(readingId, 5, JPEG);
    }
    expect(reader.calls).toHaveLength(6);

    expect(await codeOf(readings.readPage(readingId, 5, JPEG))).toBe('page_tries_used');
    expect(await codeOf(readings.readPage(readingId, 5, JPEG))).toBe('page_tries_used');
    expect(reader.calls).toHaveLength(6);

    // The ceiling is the page's: another page still reads, and the page's items are kept.
    const summary = await readings.readPage(readingId, 6, JPEG);
    expect(summary.pagesRead).toEqual([5, 6]);
  });

  it('a page read once and sent again after a lost answer still gets its three tries (F30)', async () => {
    const { readings, reader } = await setup();
    reader.script(ok([found('Fine')]), failure('other'), failure('other'));
    const { readingId } = readings.start();

    await readings.readPage(readingId, 5, JPEG); // the answer was lost on the way back
    expect(await codeOf(readings.readPage(readingId, 5, JPEG))).toBe('page_failed');
    expect(await codeOf(readings.readPage(readingId, 5, JPEG))).toBe('page_failed');

    // The page's third failed try: it reaches the reader although it is the fourth call.
    const summary = await readings.readPage(readingId, 5, JPEG);
    expect(reader.calls).toHaveLength(4);
    expect(summary.pagesRead).toEqual([5]);
  });

  it('calls answered as unavailable do not count against the ceiling of a page (F30)', async () => {
    const { readings, reader } = await setup();
    const { readingId } = readings.start();
    reader.script(...Array.from({ length: 8 }, () => unavailable));

    for (let attempt = 1; attempt <= 8; attempt += 1) {
      expect(await codeOf(readings.readPage(readingId, 2, JPEG))).toBe('claude_unavailable');
    }

    // Claude is back: the page reads, and has all its calls left.
    const summary = await readings.readPage(readingId, 2, JPEG);
    expect(summary.pagesRead).toEqual([2]);
    expect(reader.calls).toHaveLength(9);
  });

  it('an unavailable reader is claude_unavailable, is not a try, and keeps the pages already read', async () => {
    const { readings, reader } = await setup();
    const { readingId } = readings.start();
    await readings.readPage(readingId, 1, JPEG);

    // More failures than a page has tries: none of them is a try.
    reader.script(unavailable, unavailable, unavailable, unavailable);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      expect(await codeOf(readings.readPage(readingId, 2, JPEG))).toBe('claude_unavailable');
    }

    const summary = await readings.readPage(readingId, 2, JPEG);
    expect(summary.pagesRead).toEqual([1, 2]);
  });

  it('three request failures in a row become claude_unavailable and the count starts again', async () => {
    const { readings, reader } = await setup();
    reader.script(...Array.from({ length: 6 }, () => failure('request')));
    const { readingId } = readings.start();

    const codes: ReadingErrorCode[] = [];
    for (let page = 1; page <= 6; page += 1) {
      codes.push(await codeOf(readings.readPage(readingId, page, JPEG)));
    }
    expect(codes).toEqual([
      'page_failed',
      'page_failed',
      'claude_unavailable',
      'page_failed',
      'page_failed',
      'claude_unavailable',
    ]);
  });

  it('a request failure that turns into claude_unavailable gives its try back', async () => {
    const { readings, reader } = await setup();
    reader.script(failure('request'), failure('request'), failure('request'));
    const { readingId } = readings.start();

    // The same page each time, as when she taps Try again through an empty credit balance.
    expect(await codeOf(readings.readPage(readingId, 1, JPEG))).toBe('page_failed');
    expect(await codeOf(readings.readPage(readingId, 1, JPEG))).toBe('page_failed');
    expect(await codeOf(readings.readPage(readingId, 1, JPEG))).toBe('claude_unavailable');
    expect(reader.calls).toHaveLength(3);

    // Claude works again: the page has only two tries used, so a fourth send reaches the reader.
    const summary = await readings.readPage(readingId, 1, JPEG);
    expect(reader.calls).toHaveLength(4);
    expect(summary.pagesRead).toEqual([1]);
  });

  it('a page read in between starts the request failure count again', async () => {
    const { readings, reader } = await setup();
    reader.script(
      failure('request'),
      failure('request'),
      ok([found('Fine')]),
      failure('request'),
      failure('request'),
    );
    const { readingId } = readings.start();

    expect(await codeOf(readings.readPage(readingId, 1, JPEG))).toBe('page_failed');
    expect(await codeOf(readings.readPage(readingId, 2, JPEG))).toBe('page_failed');
    await readings.readPage(readingId, 3, JPEG);
    expect(await codeOf(readings.readPage(readingId, 4, JPEG))).toBe('page_failed');
    expect(await codeOf(readings.readPage(readingId, 5, JPEG))).toBe('page_failed');
  });

  it('a failure of another kind breaks the row of request failures', async () => {
    const { readings, reader } = await setup();
    reader.script(
      failure('request'),
      failure('other'),
      failure('request'),
      failure('request'),
      failure('request'),
    );
    const { readingId } = readings.start();

    const codes: ReadingErrorCode[] = [];
    for (let page = 1; page <= 5; page += 1) {
      codes.push(await codeOf(readings.readPage(readingId, page, JPEG)));
    }
    // Only the last three are a row of request failures.
    expect(codes).toEqual([
      'page_failed',
      'page_failed',
      'page_failed',
      'page_failed',
      'claude_unavailable',
    ]);
  });

  it('drops the answer of a call that finishes after its reading was replaced', async () => {
    const { readings, reader } = await setup();
    const gate = deferred<PageReading>();
    reader.script(() => gate.promise);
    const { readingId } = readings.start();

    const late = codeOf(readings.readPage(readingId, 1, JPEG));
    await settle();
    const next = readings.start();
    gate.resolve(pageReading([found('Late')]));

    expect(await late).toBe('reading_gone');
    // The new reading did not pick up the late page.
    const summary = await readings.readPage(next.readingId, 2, JPEG);
    expect(summary.pagesRead).toEqual([2]);
  });
});

describe('BogoReadings: finish', () => {
  it('finish saves one ad through the service, merged across pages, and the reading is gone afterwards', async () => {
    const { readings, reader, bogo, advance } = await setup();
    reader.script(
      ok([found('Hummus', '8 oz'), found('Bagels')]),
      ok([found('HUMMUS', '8 oz'), found('Baguette')]),
    );
    const { readingId } = readings.start();
    await readings.readPage(readingId, 2, JPEG);
    await readings.readPage(readingId, 1, JPEG);
    advance(MINUTE);

    const ad = await readings.finish(readingId, DETAILS);

    // Page 1 was read second but comes first, so its copy of Hummus is the one kept.
    expect(ad.items.map((item) => [item.name, item.page])).toEqual([
      ['HUMMUS', 1],
      ['Baguette', 1],
      ['Bagels', 2],
    ]);
    expect(ad).toMatchObject(DETAILS);
    expect(ad.savedAt).toBe(new Date(Date.parse(NOW) + MINUTE).toISOString());
    expect(bogo.current()).toEqual(ad);

    expect(await codeOf(readings.finish(readingId, DETAILS))).toBe('reading_gone');
    expect(await codeOf(readings.readPage(readingId, 3, JPEG))).toBe('reading_gone');
  });

  it('cuts the store name to 80 characters', async () => {
    const { readings } = await setup();
    const { readingId } = readings.start();
    await readings.readPage(readingId, 1, JPEG);

    const ad = await readings.finish(readingId, { ...DETAILS, storeName: 'S'.repeat(100) });
    expect(ad.storeName).toBe('S'.repeat(80));
  });

  it('finish with no items, with a date that is not real, or with the end before the start saves nothing and keeps the reading', async () => {
    const { readings, reader, bogo } = await setup();
    const { readingId } = readings.start();

    // No page read yet.
    expect(await codeOf(readings.finish(readingId, DETAILS))).toBe('no_items');
    // A page with nothing on it.
    reader.script(ok([]));
    await readings.readPage(readingId, 1, JPEG);
    expect(await codeOf(readings.finish(readingId, DETAILS))).toBe('no_items');

    await readings.readPage(readingId, 2, JPEG);
    for (const bad of [
      { ...DETAILS, validFrom: '2026-02-30' },
      { ...DETAILS, validTo: 'soon' },
      { ...DETAILS, validFrom: '' },
      { ...DETAILS, validFrom: '2026-12-16', validTo: '2026-12-15' },
    ]) {
      expect(await codeOf(readings.finish(readingId, bad))).toBe('invalid_dates');
    }
    expect(bogo.current()).toBeNull();

    // The same day for start and end is a one-day sale, which is fine; and the reading still works.
    const ad = await readings.finish(readingId, { ...DETAILS, validFrom: '2026-12-15' });
    expect(ad.items).toHaveLength(1);
    expect(bogo.current()?.id).toBe(ad.id);
  });

  it('a failed save keeps the reading, and the error reaches the caller', async () => {
    const { reader, pantry } = await setup();
    const saved: BogoAd[] = [];
    const replace = vi
      .fn<(ad: BogoAd) => Promise<BogoAd>>()
      .mockRejectedValueOnce(new Error('disk full'))
      .mockImplementation((ad) => {
        saved.push(ad);
        return Promise.resolve(ad);
      });
    let ids = 0;
    const readings = new BogoReadings({
      reader,
      bogo: { replace },
      pantry,
      now: () => Date.parse(NOW),
      newId: () => `id_${++ids}`,
    });
    const { readingId } = readings.start();
    await readings.readPage(readingId, 1, JPEG);

    await expect(readings.finish(readingId, DETAILS)).rejects.toThrow('disk full');
    await readings.finish(readingId, DETAILS);
    expect(saved).toHaveLength(1);
  });

  it('a second finish while the first is saving gets the same saved ad, and saves nothing more', async () => {
    const { reader, pantry } = await setup();
    const gate = deferred<void>();
    const replace = vi.fn(async (ad: BogoAd) => {
      await gate.promise;
      return ad;
    });
    const readings = new BogoReadings({
      reader,
      bogo: { replace },
      pantry,
      now: () => Date.parse(NOW),
      newId: () => 'id',
    });
    const { readingId } = readings.start();
    await readings.readPage(readingId, 1, JPEG);

    const first = readings.finish(readingId, DETAILS);
    await settle();
    const second = readings.finish(readingId, DETAILS);
    gate.resolve();
    const [firstAd, secondAd] = await Promise.all([first, second]);
    expect(secondAd).toBe(firstAd);
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it('the saved ad is unchanged until finish, and after a reading that is never finished', async () => {
    const { readings, bogo } = await setup();
    let next = 0;
    const existing = newAd(
      [{ ...found('Old deal'), page: 1 }],
      { storeName: 'Old store', validFrom: '2026-12-02', validTo: '2026-12-08' },
      { adId: 'ad_old', newItemId: () => `itm_${++next}` },
      '2026-12-02T10:00:00.000Z',
    );
    await bogo.replace(existing);

    const first = readings.start();
    await readings.readPage(first.readingId, 1, JPEG);
    await readings.readPage(first.readingId, 2, JPEG);
    expect(bogo.current()).toEqual(existing);

    // Abandoned: a new reading takes over and the first one is never finished.
    const second = readings.start();
    await readings.readPage(second.readingId, 1, JPEG);
    expect(bogo.current()).toEqual(existing);
  });
});

describe('BogoReadings: how long a reading lives', () => {
  it('starting a second reading makes the first reading_gone', async () => {
    const { readings } = await setup();
    const first = readings.start();
    await readings.readPage(first.readingId, 1, JPEG);
    const second = readings.start();

    expect(second.readingId).not.toBe(first.readingId);
    expect(await codeOf(readings.readPage(first.readingId, 2, JPEG))).toBe('reading_gone');
    expect(await codeOf(readings.finish(first.readingId, DETAILS))).toBe('reading_gone');
    // The new one is untouched by that.
    expect((await readings.readPage(second.readingId, 1, JPEG)).pagesRead).toEqual([1]);
  });

  it('an id that was never issued is reading_gone', async () => {
    const { readings, reader } = await setup();
    expect(await codeOf(readings.readPage('nope', 1, JPEG))).toBe('reading_gone');
    expect(await codeOf(readings.finish('nope', DETAILS))).toBe('reading_gone');
    readings.start();
    expect(await codeOf(readings.readPage('nope', 1, JPEG))).toBe('reading_gone');
    expect(reader.calls).toHaveLength(0);
  });

  it('a reading unused for 30 minutes is reading_gone; using it keeps it alive', async () => {
    const { readings, reader, advance } = await setup();
    const { readingId } = readings.start();

    advance(29 * MINUTE);
    await readings.readPage(readingId, 1, JPEG);
    // 58 minutes after the start, but only 29 since the last use.
    advance(29 * MINUTE);
    await readings.readPage(readingId, 2, JPEG);
    advance(29 * MINUTE);
    await readings.readPage(readingId, 3, JPEG);

    advance(30 * MINUTE);
    const calls = reader.calls.length;
    expect(await codeOf(readings.readPage(readingId, 4, JPEG))).toBe('reading_gone');
    expect(await codeOf(readings.finish(readingId, DETAILS))).toBe('reading_gone');
    expect(reader.calls).toHaveLength(calls);
  });

  it('a reading just under 30 minutes old can still be finished', async () => {
    const { readings, advance } = await setup();
    const { readingId } = readings.start();
    await readings.readPage(readingId, 1, JPEG);
    advance(30 * MINUTE - 1);
    const ad = await readings.finish(readingId, DETAILS);
    expect(ad.items).toHaveLength(1);
  });
});
