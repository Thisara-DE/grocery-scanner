// The uploads in progress. A reading is the pages of one weekly ad that the browser has sent so
// far: each page goes to the PageReader, and `finish` turns the pages read into one saved ad.
//
// Everything is held in memory, for one reading at a time (the household has one ad). Nothing is
// saved before `finish`, so an upload that fails or is abandoned cannot change the saved ad. A
// server restart loses the reading, and the browser is told to start again (`reading_gone`).

import { BOGO_LIMITS, bogoGroups, isIsoDate, mergeFound, newAd, type BogoAd } from '../domain/bogo';
import {
  BogoCallFailedError,
  BogoUnavailableError,
  type PageReader,
  type PageReading,
} from './bogo-reader';
import type { BogoService } from './bogo-service';
import type { PantryService } from './service';

export interface ReadingSummary {
  readingId: string;
  pagesRead: number[];
  /** After merging the same item shown on two pages. */
  itemCount: number;
  validFrom: string | null;
  validTo: string | null;
  storeName: string | null;
}

export type ReadingErrorCode =
  | 'reading_gone'
  | 'too_many_pages'
  | 'page_tries_used'
  | 'page_failed'
  | 'claude_unavailable'
  | 'no_items'
  | 'invalid_dates';

// One fixed sentence for each code: nothing from the SDK, the model or the page goes into a message.
const MESSAGES: Record<ReadingErrorCode, string> = {
  reading_gone: 'This reading is no longer there',
  too_many_pages: 'That page number is not allowed',
  page_tries_used: 'This page has been tried too many times',
  page_failed: 'This page could not be read',
  claude_unavailable: 'Claude cannot be reached right now',
  no_items: 'No items were found in the pages read',
  invalid_dates: 'The sale dates are not valid',
};

export class ReadingError extends Error {
  constructor(readonly code: ReadingErrorCode) {
    super(MESSAGES[code]);
    this.name = 'ReadingError';
  }
}

/** A reading is dropped this long after its last use. */
const IDLE_LIMIT_MS = 30 * 60_000;
/** Reader calls in flight at once, across the whole household. */
const MAX_CALLS_AT_ONCE = 3;
/** Calls that reached the reader and failed, for one page. */
const MAX_TRIES_PER_PAGE = 3;
/**
 * Calls that reached the reader, failed or not, for one page: three tries, each of which may be
 * sent once more after an answer that was lost on its way back (the call still finished and cost
 * money). Without this a page read fine could be read again for ever.
 */
const MAX_CALLS_PER_PAGE = 6;
/** Request failures in a row after which Claude is taken to be not working (an empty credit balance is a 400). */
const MAX_REQUEST_FAILURES_IN_A_ROW = 3;

interface Reading {
  id: string;
  /** What each page showed, by page number. */
  pages: Map<number, PageReading>;
  /** Failed tries, by page number. A page that is read cleans its count. */
  tries: Map<number, number>;
  /** Calls made to the reader, by page number. A page that is read keeps its count. */
  calls: Map<number, number>;
  requestFailuresInARow: number;
  lastUsed: number;
  /** The save in progress, so a double tap on Save shares it instead of saving twice. */
  saving: Promise<BogoAd> | null;
}

export class BogoReadings {
  private reading: Reading | null = null;
  private callsInFlight = 0;
  // Callers waiting for a free slot, oldest first. A slot is handed straight over, never freed and
  // grabbed again, so the waiting order is kept.
  private readonly waiting: Array<() => void> = [];

  constructor(
    private readonly deps: {
      reader: PageReader;
      bogo: Pick<BogoService, 'replace'>;
      pantry: Pick<PantryService, 'snapshot'>;
      now: () => number;
      newId: () => string;
    },
  ) {}

  /** Starts a reading and drops any other. */
  start(): ReadingSummary {
    this.reading = {
      id: this.deps.newId(),
      pages: new Map(),
      tries: new Map(),
      calls: new Map(),
      requestFailuresInARow: 0,
      lastUsed: this.deps.now(),
      saving: null,
    };
    return this.summary(this.reading);
  }

  /** `page` is 1 to 40. Reading a page again replaces its items. */
  async readPage(readingId: string, page: number, jpeg: Buffer): Promise<ReadingSummary> {
    const reading = this.use(readingId);
    if (!Number.isInteger(page) || page < 1 || page > BOGO_LIMITS.pagesPerReading) {
      throw new ReadingError('too_many_pages');
    }
    this.requireTryLeft(reading, page);

    await this.takeSlot();
    try {
      // Time passes while waiting for a slot: the reading may have been dropped, or the same page
      // may have used up its tries in another call.
      this.requireCurrent(reading);
      this.requireTryLeft(reading, page);
      // Counted before the call starts, so two sends of one page at once cannot both pass the last slot.
      reading.calls.set(page, (reading.calls.get(page) ?? 0) + 1);

      const snapshot = this.deps.pantry.snapshot();
      const context = { page, groups: bogoGroups(snapshot.products), today: snapshot.today };
      const found = await this.callReader(reading, page, jpeg, context);

      // The reading may have been replaced while Claude was reading: its answer is not wanted.
      this.requireCurrent(reading);
      reading.pages.set(page, found);
      reading.tries.delete(page);
      reading.requestFailuresInARow = 0;
      reading.lastUsed = this.deps.now();
      return this.summary(reading);
    } finally {
      this.freeSlot();
    }
  }

  /** Saves the pages read so far as the ad and ends the reading. */
  async finish(
    readingId: string,
    details: { validFrom: string; validTo: string; storeName: string },
  ): Promise<BogoAd> {
    const reading = this.use(readingId);
    // A second Save while the first is still saving gets the first one's answer.
    if (reading.saving) return reading.saving;

    // ISO dates sort as text, so comparing the strings compares the days.
    const datesOk =
      isIsoDate(details.validFrom) &&
      isIsoDate(details.validTo) &&
      details.validTo >= details.validFrom;
    if (!datesOk) throw new ReadingError('invalid_dates');

    const items = this.merged(reading);
    if (items.length === 0) throw new ReadingError('no_items');

    const ad = newAd(
      items,
      {
        validFrom: details.validFrom,
        validTo: details.validTo,
        // Cut by whole characters, never through half an emoji.
        storeName: Array.from(details.storeName.trim())
          .slice(0, BOGO_LIMITS.storeName)
          .join('')
          .trimEnd(),
      },
      { adId: this.deps.newId(), newItemId: this.deps.newId },
      new Date(this.deps.now()).toISOString(),
    );

    reading.saving = this.deps.bogo
      .replace(ad)
      .then((saved) => {
        // The reading ends only now: if the save failed, the pages are still here to try again.
        if (this.reading === reading) this.reading = null;
        return saved;
      })
      .finally(() => {
        reading.saving = null;
      });
    return reading.saving;
  }

  /** Calls the reader and turns its failures into reading errors, counting tries. */
  private async callReader(
    reading: Reading,
    page: number,
    jpeg: Buffer,
    context: { page: number; groups: string[]; today: string },
  ): Promise<PageReading> {
    try {
      return await this.deps.reader.read(jpeg, context);
    } catch (error) {
      if (error instanceof BogoUnavailableError) {
        // No page can be read now, whatever the page: not a try, and not a call, for this one.
        reading.requestFailuresInARow = 0;
        this.giveBackCall(reading, page);
        throw new ReadingError('claude_unavailable');
      }
      if (error instanceof BogoCallFailedError) {
        reading.tries.set(page, (reading.tries.get(page) ?? 0) + 1);
        // Only a row of request failures counts: any other outcome starts the count again.
        reading.requestFailuresInARow =
          error.kind === 'request' ? reading.requestFailuresInARow + 1 : 0;
        if (reading.requestFailuresInARow >= MAX_REQUEST_FAILURES_IN_A_ROW) {
          reading.requestFailuresInARow = 0;
          // An unavailable answer is not a try, so this call's try is given back. Otherwise a page
          // retried through an empty credit balance would be out of tries after the top-up.
          reading.tries.set(page, (reading.tries.get(page) ?? 1) - 1);
          this.giveBackCall(reading, page);
          throw new ReadingError('claude_unavailable');
        }
        throw new ReadingError('page_failed');
      }
      throw error;
    }
  }

  /**
   * The current reading if `readingId` is it and it was used in the last 30 minutes, and now
   * counts as used. The time limit is checked here, when the reading is next wanted, so no timer
   * is needed.
   */
  private use(readingId: string): Reading {
    const reading = this.reading;
    if (reading === null || reading.id !== readingId) throw new ReadingError('reading_gone');
    if (this.deps.now() - reading.lastUsed >= IDLE_LIMIT_MS) {
      this.reading = null;
      throw new ReadingError('reading_gone');
    }
    reading.lastUsed = this.deps.now();
    return reading;
  }

  private requireCurrent(reading: Reading): void {
    if (this.reading !== reading) throw new ReadingError('reading_gone');
  }

  /** The same answer for both ceilings: the page has been tried too many times. */
  private requireTryLeft(reading: Reading, page: number): void {
    if (
      (reading.tries.get(page) ?? 0) >= MAX_TRIES_PER_PAGE ||
      (reading.calls.get(page) ?? 0) >= MAX_CALLS_PER_PAGE
    ) {
      throw new ReadingError('page_tries_used');
    }
  }

  /** An unavailable answer is not a call against the page's ceiling, as it is not a try. */
  private giveBackCall(reading: Reading, page: number): void {
    reading.calls.set(page, Math.max(0, (reading.calls.get(page) ?? 1) - 1));
  }

  private async takeSlot(): Promise<void> {
    if (this.callsInFlight < MAX_CALLS_AT_ONCE) {
      this.callsInFlight += 1;
      return;
    }
    // The slot is counted for this caller by freeSlot, which hands it over.
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private freeSlot(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.callsInFlight -= 1;
  }

  private merged(reading: Reading) {
    return mergeFound([...reading.pages].map(([page, found]) => ({ page, items: found.items })));
  }

  /** The dates and store come from the lowest page that shows each one. */
  private summary(reading: Reading): ReadingSummary {
    const pageNumbers = [...reading.pages.keys()].sort((a, b) => a - b);
    const lowest = <K extends 'validFrom' | 'validTo' | 'storeName'>(field: K) => {
      for (const page of pageNumbers) {
        const value = reading.pages.get(page)?.[field];
        if (value !== null && value !== undefined) return value;
      }
      return null;
    };
    return {
      readingId: reading.id,
      pagesRead: pageNumbers,
      itemCount: this.merged(reading).length,
      validFrom: lowest('validFrom'),
      validTo: lowest('validTo'),
      storeName: lowest('storeName'),
    };
  }
}
