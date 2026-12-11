// Sorts products into types ("Soups", "Frozen meals") in the background, one at a time, by
// asking a classifier (Claude, wired in main.ts). It never gets in the way of the pantry:
// a save does not wait for it, a failure here only means a product stays unsorted, and it
// never replaces a type a person chose.

import {
  canonicalCategory,
  findKnownCategory,
  isUsableCategory,
  knownCategories,
} from '../domain/categories';
import { RuleError } from '../domain/apply';
import type { Command } from '../domain/commands';
import type { ProductRecord } from '../domain/records';
import type { PantryService, SortingStatus } from './service';

/** The product text the classifier sees. It is untrusted data, never instructions. */
export interface ProductForSorting {
  name: string;
  brand: string;
  size: string;
  ingredients: string;
}

export interface ProductClassifier {
  /** @throws ClassifierFailedError for this product; ClassifierUnavailableError when no product can be sorted now. */
  classify(product: ProductForSorting, known: readonly string[]): Promise<string>;
}

/**
 * The classifier could not sort this one product (an unusable answer, a refusal, no answer in the
 * expected shape, a request the API says is wrong, a call that timed out). It counts as a try for
 * that product.
 */
export class ClassifierFailedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ClassifierFailedError';
  }
}

/**
 * The classifier cannot sort any product right now (no key, no network, rejected key, a wrong
 * model name, a rate limit, an outage).
 *
 * `reason` is the one part the sorter may log: the status and class name of the failure (for
 * example "401 AuthenticationError"), or the class name alone when there is no status. It never
 * holds text from the SDK or the model, so it cannot hold the key. The message is not logged.
 */
export class ClassifierUnavailableError extends Error {
  constructor(
    message: string,
    readonly reason: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ClassifierUnavailableError';
  }
}

export interface SorterDeps {
  service: Pick<PantryService, 'snapshot' | 'execute' | 'onCommitted'>;
  classifier: ProductClassifier;
  now: () => number;
  newOperationId: () => string;
  log: (line: string) => void;
}

const MAX_TRIES = 5;
const MINUTE = 60_000;
// After failed try number n (1, 2, 3, 4), wait this many minutes. The fifth failure gives up.
const WAIT_MINUTES = [1, 5, 15, 60];
const PAUSE_MS = 15 * MINUTE;
const TICK_MS = 60_000;
const MAX_INGREDIENTS_SENT = 1500;

export class ProductSorter {
  private started = false;
  private listening = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  // The pass that is running now, if any. A pass never rejects.
  private running: Promise<void> | null = null;
  // Set when work arrives while a pass is running, so that pass looks once more before it ends.
  private rerun = false;

  // All of this lives in memory only: a restart gives every product a fresh start.
  private readonly tries = new Map<string, number>();
  private readonly dueAt = new Map<string, number>();
  private readonly gaveUp = new Set<string>();
  // Products that were being tried when the sorter paused, and when they may be tried again. This
  // is not a try: it only lets the probe after a pause reach a different product first.
  private readonly heldBack = new Map<string, number>();
  private paused = false;
  private pausedAt = 0;

  constructor(private readonly deps: SorterDeps) {}

  /** Listens for saved commands, starts the 60 second tick and runs a first pass. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.paused = false;

    // The service cannot remove a listener, so it is added once and checks `started` itself.
    if (!this.listening) {
      this.listening = true;
      this.deps.service.onCommitted((command) => this.onCommitted(command));
    }

    this.timer = setInterval(() => this.requestPass(), TICK_MS);
    // A waiting timer must not keep the server process alive on its own.
    this.timer.unref();
    this.requestPass();
  }

  /** No timer is left and no call starts afterwards. A call already on its way is not saved. */
  stop(): void {
    this.started = false;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** Never throws: the service reads this for every snapshot. */
  status(): SortingStatus {
    if (!this.started) return { state: 'off', gaveUp: [] };
    return { state: this.paused ? 'paused' : 'working', gaveUp: [...this.gaveUp] };
  }

  /** Resolves when no pass is running. For tests. */
  async idle(): Promise<void> {
    while (this.running !== null) await this.running;
  }

  // Must stay synchronous and quiet: the service cannot catch a rejected promise from a listener.
  private onCommitted(command: Command): void {
    if (!this.started) return;
    if (command.action === 'clear_category') {
      // A cleared product gets a fresh start, whatever happened to it before.
      if ('productId' in command.target) {
        this.forget(command.target.productId);
      } else {
        this.tries.clear();
        this.dueAt.clear();
        this.gaveUp.clear();
        this.heldBack.clear();
      }
    }
    if (command.action === 'set_category') {
      // A person's type ends the matter for that product, so it is no longer "given up".
      if (command.source === 'household_action') this.forget(command.productId);
      return;
    }
    // Anything else may have added a product with no type.
    this.requestPass();
  }

  private forget(productId: string): void {
    this.tries.delete(productId);
    this.dueAt.delete(productId);
    this.gaveUp.delete(productId);
    this.heldBack.delete(productId);
  }

  /** Makes sure a pass runs soon. At most one pass runs at a time, so calls never overlap. */
  private requestPass(): void {
    if (!this.started) return;
    if (this.running !== null) {
      this.rerun = true;
      return;
    }
    // Starting in a microtask keeps the caller (a service listener or the timer) from doing any work.
    this.running = Promise.resolve()
      .then(() => this.runPasses())
      .finally(() => {
        this.running = null;
        // Work that arrived after the last check for it, but before this pass was marked finished.
        if (this.rerun && this.started) this.requestPass();
      });
  }

  private async runPasses(): Promise<void> {
    try {
      do {
        this.rerun = false;
        await this.sortWhatIsDue();
      } while (this.rerun && this.started);
    } catch (error) {
      // Nothing is allowed to escape: the sorter is a helper, not a part of saving.
      this.deps.log(`sorter: a pass stopped early (${errorName(error)})`);
    }
  }

  private async sortWhatIsDue(): Promise<void> {
    while (this.started) {
      const product = this.nextProduct();
      if (product === null) return;
      await this.sortOne(product);
    }
  }

  /** The first product with no type that is not given up and is due, or null. */
  private nextProduct(): ProductRecord | null {
    // A paused sorter makes no calls until the pause is over, then tries one product.
    if (this.paused && this.deps.now() - this.pausedAt < PAUSE_MS) return null;

    const now = this.deps.now();
    return (
      this.deps.service
        .snapshot()
        .products.find(
          (product) =>
            isUnsorted(product) &&
            !this.gaveUp.has(product.product_id) &&
            (this.dueAt.get(product.product_id) ?? 0) <= now &&
            (this.heldBack.get(product.product_id) ?? 0) <= now,
        ) ?? null
    );
  }

  private async sortOne(product: ProductRecord): Promise<void> {
    const id = product.product_id;
    const known = knownCategories(this.deps.service.snapshot().products);

    // The next probe of a paused sorter waits a full pause from now, unless this call works.
    if (this.paused) this.pausedAt = this.deps.now();

    let answer: string;
    try {
      answer = await this.deps.classifier.classify(describe(product), known);
    } catch (error) {
      if (error instanceof ClassifierUnavailableError) {
        // Not this product's fault, so it keeps all its tries. It does move behind the others for
        // a moment, so the probe at the end of the pause tries a different product when there is
        // one: if the cause was something about this product after all, the rest are still sorted.
        this.paused = true;
        this.pausedAt = this.deps.now();
        this.heldBack.set(id, this.pausedAt + PAUSE_MS + TICK_MS);
        // Only the typed reason is logged, never the error's message.
        this.deps.log(
          `sorter: paused, the classifier is unavailable: ${error.reason} (product ${id})`,
        );
      } else {
        this.failedTry(
          id,
          error instanceof ClassifierFailedError ? 'classifier failed' : errorName(error),
        );
      }
      return;
    }
    // The classifier answered, so it is available again, and nothing is held back by a pause.
    this.paused = false;
    this.heldBack.clear();

    // Stopped while waiting: leave the pantry alone.
    if (!this.started) return;

    // One of the household's own types is accepted as it is, whatever its characters or length
    // (a person may save up to 60 of anything); the classifier was offered exactly these. A new
    // type must pass isUsableCategory, which is what keeps injected text out of the pantry.
    const knownSpelling = findKnownCategory(answer, known);
    if (knownSpelling === undefined && !isUsableCategory(answer)) {
      this.failedTry(id, 'unusable answer');
      return;
    }

    // Look again before writing: a person may have chosen a type while Claude was answering.
    const fresh = this.deps.service.snapshot();
    const current = fresh.products.find((candidate) => candidate.product_id === id);
    if (current === undefined || !isUnsorted(current)) return;

    try {
      await this.deps.service.execute({
        action: 'set_category',
        operationId: this.deps.newOperationId(),
        productId: id,
        // The household's own spelling when there is one ("soups" is saved as "Soups").
        category: knownSpelling ?? canonicalCategory(answer, knownCategories(fresh.products)),
        source: 'derived_estimate',
      });
      this.forget(id);
    } catch (error) {
      // A person got there first, in the moment between the look and the save. Their type stays.
      if (error instanceof RuleError && error.code === 'category_set_by_person') return;
      const code = error instanceof RuleError ? ` ${error.code}` : '';
      this.failedTry(id, `save failed: ${errorName(error)}${code}`);
    }
  }

  private failedTry(id: string, kind: string): void {
    const count = (this.tries.get(id) ?? 0) + 1;
    this.tries.set(id, count);

    const wait = WAIT_MINUTES[count - 1];
    if (count >= MAX_TRIES || wait === undefined) {
      this.gaveUp.add(id);
      this.dueAt.delete(id);
      this.deps.log(`sorter: gave up on product ${id} after ${count} tries (${kind})`);
      return;
    }
    this.dueAt.set(id, this.deps.now() + wait * MINUTE);
    this.deps.log(`sorter: try ${count} of ${MAX_TRIES} failed for product ${id} (${kind})`);
  }
}

// A product is open for Claude only while it has no type and no person has chosen one. (A person's
// choice always comes with a type, so the second test is a safety net against a busy loop.)
function isUnsorted(product: ProductRecord): boolean {
  return product.category === '' && product.category_source !== 'household_action';
}

function describe(product: ProductRecord): ProductForSorting {
  const size =
    product.net_quantity === null ? '' : `${product.net_quantity} ${product.net_unit}`.trim();
  return {
    name: product.name,
    brand: product.brand,
    size,
    ingredients: product.ingredients_text.slice(0, MAX_INGREDIENTS_SENT),
  };
}

// Only the kind of error goes in a log line, never its text, which could hold product text.
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}
