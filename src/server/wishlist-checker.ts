// Checks the household wishlist against the saved weekly ad in the background: it asks a WishChecker
// (Claude, wired in main.ts) which items of the ad match each wish that has no answer for this ad, and
// records the answer on the wishlist. It is built like BogoMatcher and is a helper in the same way: a
// save, an add or a remove never waits for it, a failure here only means the tab says "Not checked",
// and nothing in it ever throws to a caller.
//
// Nothing here loops on its own work. Recording an answer changes the wishlist, which wakes this
// checker again after a short wait; that run finds every wish answered, so it ends without a call.
//
// Wish text is never logged: a log line carries the ad id and the kind of an error only.

import type { BogoAd } from '../domain/bogo';
import { wishesToCheck, type Wish } from '../domain/wishlist';
import { BogoUnavailableError, type WishChecker } from './bogo-reader';
import type { BogoService } from './bogo-service';
import type { PantryService } from './service';
import type { WishlistService } from './wishlist-service';

export interface WishlistCheckerDeps {
  wishlist: Pick<WishlistService, 'snapshot' | 'recordAnswers' | 'recordGaveUp' | 'onChanged'>;
  bogo: Pick<BogoService, 'current' | 'onChanged'>;
  pantry: Pick<PantryService, 'snapshot'>;
  checker: WishChecker;
  now: () => number;
  log: (line: string) => void;
}

const MAX_TRIES = 5;
const MINUTE = 60_000;
// After failed try number n (1, 2, 3, 4), wait this many minutes. The fifth failure gives up.
const WAIT_MINUTES = [1, 5, 15, 60];
const TICK_MS = 60_000;
// A change to the wishlist is looked at this long after the last one, so a burst of adds is one run.
const ADD_QUIET_MS = 5_000;

export class WishlistChecker {
  private started = false;
  private listening = false;
  private tick: ReturnType<typeof setInterval> | null = null;
  private addWait: ReturnType<typeof setTimeout> | null = null;

  // The run that is going now, if any. It never rejects.
  private running: Promise<void> | null = null;
  // Set when work arrives during a run, so that run looks once more before it ends.
  private rerun = false;

  // What has happened to the ad being checked. It lives in memory only and starts fresh for each ad
  // and after a restart. `gaveUpSeen` holds the wishes that were due when the checker gave up: only a
  // due wish that is not among them starts it again.
  private adId: string | null = null;
  private tries = 0;
  private dueAt = 0;
  private gaveUpSeen: Set<string> | null = null;

  constructor(private readonly deps: WishlistCheckerDeps) {}

  /** Listens for saved ads and wishlist changes, starts the 60 second tick and makes a first run. */
  start(): void {
    if (this.started) return;
    this.started = true;

    // The services cannot remove a listener, so each is added once and checks `started` itself.
    // Both listeners stay synchronous and quiet: a service cannot catch a rejected promise from one.
    if (!this.listening) {
      this.listening = true;
      this.deps.bogo.onChanged(() => this.requestRun());
      this.deps.wishlist.onChanged(() => this.waitForQuiet());
    }

    this.tick = setInterval(() => {
      // While a wishlist change is waiting for its quiet time, that wait decides, not the tick.
      if (this.addWait === null) this.requestRun();
    }, TICK_MS);
    // A waiting timer must not keep the server process alive on its own.
    this.tick.unref();
    this.requestRun();
  }

  /** No timer is left and no call starts afterwards. A call already on its way is not saved. */
  stop(): void {
    this.started = false;
    if (this.tick !== null) clearInterval(this.tick);
    this.tick = null;
    if (this.addWait !== null) clearTimeout(this.addWait);
    this.addWait = null;
  }

  /** Resolves when no run is in flight. For tests. */
  async idle(): Promise<void> {
    while (this.running !== null) await this.running;
  }

  /** The wishlist changed: look 5 seconds after the last change. */
  private waitForQuiet(): void {
    if (!this.started) return;
    if (this.addWait !== null) clearTimeout(this.addWait);
    this.addWait = setTimeout(() => {
      this.addWait = null;
      this.requestRun();
    }, ADD_QUIET_MS);
    this.addWait.unref();
  }

  /** Makes sure a run happens soon. At most one run goes at a time, so calls never overlap. */
  private requestRun(): void {
    if (!this.started) return;
    if (this.running !== null) {
      this.rerun = true;
      return;
    }
    // Starting in a microtask keeps the caller (a service listener or a timer) from doing any work.
    this.running = Promise.resolve()
      .then(() => this.runUntilQuiet())
      .finally(() => {
        this.running = null;
        // Work that arrived after the last look, but before the run was marked finished.
        if (this.rerun && this.started) this.requestRun();
      });
  }

  private async runUntilQuiet(): Promise<void> {
    try {
      do {
        this.rerun = false;
        await this.checkIfNeeded();
      } while (this.rerun && this.started);
    } catch (error) {
      // Nothing is allowed to escape: the checker is a helper, not a part of saving.
      this.deps.log(`wishlist checker: a run stopped early (${errorName(error)})`);
    }
  }

  private async checkIfNeeded(): Promise<void> {
    const ad = this.deps.bogo.current();
    if (ad === null) return;
    if (ad.id !== this.adId) {
      // A new ad: nothing about the last one carries over.
      this.adId = ad.id;
      this.tries = 0;
      this.dueAt = 0;
      this.gaveUpSeen = null;
    }

    const { available, list } = this.deps.wishlist.snapshot();
    if (!available) return;
    const due = wishesToCheck(list, ad, this.deps.pantry.snapshot().today);
    if (due.length === 0) return;

    if (this.gaveUpSeen !== null) {
      // After giving up, only a wish that was not due then is a reason to try again.
      const gaveUpSeen = this.gaveUpSeen;
      if (due.every((wish) => gaveUpSeen.has(wish.id))) return;
      this.gaveUpSeen = null;
      this.tries = 0;
      this.dueAt = 0;
    }
    if (this.deps.now() < this.dueAt) return;

    await this.checkOnce(ad, due);
  }

  private async checkOnce(ad: BogoAd, due: readonly Wish[]): Promise<void> {
    try {
      // An ad with no items needs no question: every wish matches nothing.
      const answer =
        ad.items.length === 0
          ? []
          : await this.deps.checker.check(
              due.map((wish) => wish.text),
              ad.items.map(({ name, details }) => ({ name, details })),
            );
      // Stopped while waiting: leave the wishlist alone.
      if (!this.started) return;

      const answers: Array<{ wishId: string; itemIds: string[] }> = [];
      for (const entry of answer) {
        const wish = due[entry.wish];
        if (wish === undefined) continue;
        answers.push({
          wishId: wish.id,
          itemIds: entry.items.flatMap((position) => {
            const item = ad.items[position];
            return item === undefined ? [] : [item.id];
          }),
        });
      }
      // Every wish sent is recorded as checked, matched or not. The answer goes under the id of the
      // ad it was read from, so for an ad replaced meanwhile it never shows on the new ad, and a wish
      // removed meanwhile is skipped by the service.
      await this.deps.wishlist.recordAnswers(
        ad.id,
        answers,
        due.map((wish) => wish.id),
      );
      this.tries = 0;
      this.dueAt = 0;
    } catch (error) {
      await this.failedTry(ad.id, due, error);
    }
  }

  private async failedTry(adId: string, due: readonly Wish[], error: unknown): Promise<void> {
    this.tries += 1;
    // Only the kind of error is logged, never its text, which could hold wish or ad text.
    const kind =
      error instanceof BogoUnavailableError ? `unavailable: ${error.reason}` : errorName(error);

    const wait = WAIT_MINUTES[this.tries - 1];
    if (this.tries >= MAX_TRIES || wait === undefined) {
      this.gaveUpSeen = new Set(due.map((wish) => wish.id));
      this.dueAt = 0;
      this.deps.log(`wishlist checker: gave up on ad ${adId} after ${this.tries} tries (${kind})`);
      try {
        await this.deps.wishlist.recordGaveUp(adId);
      } catch (recordError) {
        this.deps.log(`wishlist checker: could not record giving up (${errorName(recordError)})`);
      }
      return;
    }
    this.dueAt = this.deps.now() + wait * MINUTE;
    this.deps.log(`wishlist checker: try ${this.tries} of ${MAX_TRIES} failed (${kind})`);
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}
