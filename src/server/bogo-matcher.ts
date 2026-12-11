// Matches the saved weekly ad to the pantry in the background: it asks a StockMatcher (Claude, wired
// in main.ts) which products in stock are the same as, or like, each ad item, and records the answer
// on the ad. It is a helper like ProductSorter: a save, a scan or a use never waits for it, a failure
// here only means the tab says "Stock not checked", and nothing in it ever throws to a caller.

import { needsMatch, type BogoAd, type ItemMatch } from '../domain/bogo';
import type { ProductRecord } from '../domain/records';
import { BogoUnavailableError, type MatchProduct, type StockMatcher } from './bogo-reader';
import type { BogoService } from './bogo-service';
import type { PantryService, PantrySnapshot } from './service';

export interface MatcherDeps {
  bogo: Pick<BogoService, 'current' | 'recordMatches' | 'recordMatchGaveUp' | 'onChanged'>;
  pantry: Pick<PantryService, 'snapshot' | 'onCommitted'>;
  matcher: StockMatcher;
  now: () => number;
  log: (line: string) => void;
}

const MAX_TRIES = 5;
const MINUTE = 60_000;
// After failed try number n (1, 2, 3, 4), wait this many minutes. The fifth failure gives up.
const WAIT_MINUTES = [1, 5, 15, 60];
const TICK_MS = 60_000;
// A pantry change is looked at this long after the last one, so a burst of adds is one run.
const PANTRY_QUIET_MS = 30_000;

export class BogoMatcher {
  private started = false;
  private listening = false;
  private tick: ReturnType<typeof setInterval> | null = null;
  private pantryWait: ReturnType<typeof setTimeout> | null = null;

  // The run that is going now, if any. It never rejects.
  private running: Promise<void> | null = null;
  // Set when work arrives during a run, so that run looks once more before it ends.
  private rerun = false;

  // What has happened to the ad being matched. It lives in memory only and starts fresh for each ad
  // and after a restart. `gaveUpSeen` holds the products in stock when the matcher gave up: only a
  // product that is not among them starts it again.
  private adId: string | null = null;
  private tries = 0;
  private dueAt = 0;
  private gaveUpSeen: Set<string> | null = null;

  constructor(private readonly deps: MatcherDeps) {}

  /** Listens for saved ads and pantry changes, starts the 60 second tick and makes a first run. */
  start(): void {
    if (this.started) return;
    this.started = true;

    // The services cannot remove a listener, so each is added once and checks `started` itself.
    // Both listeners stay synchronous and quiet: a service cannot catch a rejected promise from one.
    if (!this.listening) {
      this.listening = true;
      this.deps.bogo.onChanged(() => this.requestRun());
      this.deps.pantry.onCommitted(() => this.waitForQuiet());
    }

    this.tick = setInterval(() => {
      // While a pantry change is waiting for its quiet time, that wait decides, not the tick.
      if (this.pantryWait === null) this.requestRun();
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
    if (this.pantryWait !== null) clearTimeout(this.pantryWait);
    this.pantryWait = null;
  }

  /** Resolves when no run is in flight. For tests. */
  async idle(): Promise<void> {
    while (this.running !== null) await this.running;
  }

  /** The pantry changed: look 30 seconds after the last change. */
  private waitForQuiet(): void {
    if (!this.started) return;
    if (this.pantryWait !== null) clearTimeout(this.pantryWait);
    this.pantryWait = setTimeout(() => {
      this.pantryWait = null;
      this.requestRun();
    }, PANTRY_QUIET_MS);
    this.pantryWait.unref();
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
        await this.matchIfNeeded();
      } while (this.rerun && this.started);
    } catch (error) {
      // Nothing is allowed to escape: the matcher is a helper, not a part of saving.
      this.deps.log(`bogo matcher: a run stopped early (${errorName(error)})`);
    }
  }

  private async matchIfNeeded(): Promise<void> {
    const ad = this.deps.bogo.current();
    if (ad === null) return;
    if (ad.id !== this.adId) {
      // A new ad: nothing about the last one carries over.
      this.adId = ad.id;
      this.tries = 0;
      this.dueAt = 0;
      this.gaveUpSeen = null;
    }

    const snapshot = this.deps.pantry.snapshot();
    const products = productsInStock(snapshot);
    const ids = products.map((product) => product.product_id);
    if (!needsMatch(ad, ids, snapshot.today)) return;

    if (this.gaveUpSeen !== null) {
      // After giving up, only a product in stock that was not there then is a reason to try again.
      const gaveUpSeen = this.gaveUpSeen;
      if (ids.every((id) => gaveUpSeen.has(id))) return;
      this.gaveUpSeen = null;
      this.tries = 0;
      this.dueAt = 0;
    }
    if (this.deps.now() < this.dueAt) return;

    await this.matchOnce(ad, products);
  }

  private async matchOnce(ad: BogoAd, products: readonly ProductRecord[]): Promise<void> {
    try {
      // Nothing in stock needs no question: every item matches nothing.
      const answer =
        products.length === 0
          ? []
          : await this.deps.matcher.match(
              ad.items.map(({ name, details }) => ({ name, details })),
              products.map(describe),
            );
      // Stopped while waiting: leave the ad alone.
      if (!this.started) return;

      const matches: ItemMatch[] = [];
      for (const entry of answer) {
        const item = ad.items[entry.item];
        if (item === undefined) continue;
        matches.push({
          itemId: item.id,
          same: idsAt(entry.same, products),
          similar: idsAt(entry.similar, products),
        });
      }
      // Every product sent is recorded as seen, matched or not. For an ad that was replaced
      // meanwhile the service does nothing, so the old run's answer never lands on the new ad.
      await this.deps.bogo.recordMatches(
        ad.id,
        matches,
        products.map((product) => product.product_id),
      );
      this.tries = 0;
      this.dueAt = 0;
    } catch (error) {
      await this.failedTry(ad.id, products, error);
    }
  }

  private async failedTry(
    adId: string,
    products: readonly ProductRecord[],
    error: unknown,
  ): Promise<void> {
    this.tries += 1;
    // Only the kind of error is logged, never its text, which could hold ad or product text.
    const kind =
      error instanceof BogoUnavailableError ? `unavailable: ${error.reason}` : errorName(error);

    const wait = WAIT_MINUTES[this.tries - 1];
    if (this.tries >= MAX_TRIES || wait === undefined) {
      this.gaveUpSeen = new Set(products.map((product) => product.product_id));
      this.dueAt = 0;
      this.deps.log(`bogo matcher: gave up on ad ${adId} after ${this.tries} tries (${kind})`);
      try {
        await this.deps.bogo.recordMatchGaveUp(adId);
      } catch (recordError) {
        this.deps.log(`bogo matcher: could not record giving up (${errorName(recordError)})`);
      }
      return;
    }
    this.dueAt = this.deps.now() + wait * MINUTE;
    this.deps.log(`bogo matcher: try ${this.tries} of ${MAX_TRIES} failed (${kind})`);
  }
}

/** Products with at least one package in stock, counted as the pantry view counts them. */
function productsInStock(snapshot: PantrySnapshot): ProductRecord[] {
  const inStock = new Set<string>();
  for (const row of snapshot.stock) {
    if ((row.package_count ?? 0) > 0) inStock.add(row.product_id);
  }
  return snapshot.products.filter((product) => inStock.has(product.product_id));
}

function describe(product: ProductRecord): MatchProduct {
  // The same size text the product sorter builds.
  const size =
    product.net_quantity === null ? '' : `${product.net_quantity} ${product.net_unit}`.trim();
  return { name: product.name, brand: product.brand, variant: product.variant, size };
}

/** The ids at the positions given; a position outside the list is skipped. */
function idsAt(positions: readonly number[], products: readonly ProductRecord[]): string[] {
  return positions.flatMap((position) => {
    const product = products[position];
    return product === undefined ? [] : [product.product_id];
  });
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}
