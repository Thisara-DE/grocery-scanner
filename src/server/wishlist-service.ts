// The single write path into the household wishlist, built like BogoService: every change runs one
// at a time through a queue (check, change, save, then swap in the new list), and reads never wait
// and never see a half-finished change.
//
// One rule is stricter than for the ad. The wishlist is what the household typed in and cannot be
// made again, and WishlistFileStore.save has no guard of its own. So when the file could not be
// loaded (unreadable, or written by a newer version), this service is the guard: it is
// unavailable, every change is refused before it reaches the store, and `store.save` is never
// called. The same holds until init has run, because nothing is known about the file before that.
//
// Wish text is never logged: a log line carries only the kind of an error.

import {
  EMPTY_WISHLIST,
  addWish,
  applyAnswers,
  dismissNotice,
  recordGaveUp,
  removeWish,
  type Wishlist,
} from '../domain/wishlist';
import { errorCode } from './file-store';
import { WishlistUnreadableError, type WishlistStore } from './wishlist-store';

/** The wishlist file could not be loaded, so no change is accepted. */
export class WishlistUnavailableError extends Error {
  constructor() {
    super('The wishlist could not be loaded');
    this.name = 'WishlistUnavailableError';
  }
}

export interface WishlistSnapshot {
  available: boolean;
  list: Wishlist;
}

export class WishlistService {
  private list: Wishlist = EMPTY_WISHLIST;
  // False until init has loaded the file, and for good if it could not be loaded.
  private available = false;
  // Each change waits for the one before it. The tail never rejects, so one failure cannot block
  // the changes behind it.
  private queue: Promise<unknown> = Promise.resolve();
  private readonly changedListeners: Array<(list: Wishlist) => void> = [];

  constructor(
    private readonly store: WishlistStore,
    private readonly clock: () => Date,
    private readonly newId: () => string,
    private readonly log: (line: string) => void = (line) => console.error(line),
  ) {}

  /** Loads the saved list. Never rejects: whatever goes wrong, the service is unavailable or empty. */
  async init(): Promise<void> {
    let loaded: Awaited<ReturnType<WishlistStore['load']>>;
    try {
      loaded = await this.store.load();
    } catch (error) {
      this.available = false;
      this.list = EMPTY_WISHLIST;
      // The kind of failure only: an error's message could quote the file.
      const kind =
        error instanceof WishlistUnreadableError
          ? error.kind
          : (errorCode(error) ?? (error instanceof Error ? error.name : 'unknown'));
      this.log(`The wishlist could not be loaded (${kind}). It is left untouched.`);
      return;
    }

    // A copy: the store may hand back a shared object (the empty list), which must never change.
    this.list = structuredClone(loaded.list);
    this.available = true;
    if (!loaded.startedAgain) return;

    // The damaged file was set aside. Save the notice now so it survives a restart. It goes through
    // the queue like any change: a change made meanwhile waits, then builds on a list that already
    // has the notice, so neither can drop the other.
    await this.enqueue(async () => {
      const next: Wishlist = { ...this.list, startedAgainAt: this.now() };
      try {
        await this.saveAndKeep(next);
      } catch (error) {
        // Not saved, but the notice still shows until the next change saves it.
        this.log(
          `The wishlist notice could not be saved (${errorCode(error) ?? (error instanceof Error ? error.name : 'unknown')}).`,
        );
        this.list = next;
      }
    });
  }

  /** The list as a copy: changing it changes nothing. It is the empty list when unavailable. */
  snapshot(): WishlistSnapshot {
    return { available: this.available, list: structuredClone(this.list) };
  }

  /** @throws WishRuleError | WishlistUnavailableError */
  add(text: string): Promise<Wishlist> {
    return this.change((list) => addWish(list, text, this.newId(), this.now()));
  }

  remove(wishId: string): Promise<Wishlist> {
    return this.change((list) => removeWish(list, wishId));
  }

  dismissNotice(): Promise<Wishlist> {
    return this.change((list) => dismissNotice(list));
  }

  /** Stores what a check found. While unavailable, it does nothing. */
  async recordAnswers(
    adId: string,
    answers: ReadonlyArray<{ wishId: string; itemIds: readonly string[] }>,
    checkedWishIds: readonly string[],
  ): Promise<void> {
    await this.changeIfAvailable((list) =>
      applyAnswers(list, adId, answers, checkedWishIds, this.now()),
    );
  }

  /** Stores that the checker stopped trying. While unavailable, it does nothing. */
  async recordGaveUp(adId: string): Promise<void> {
    await this.changeIfAvailable((list) => recordGaveUp(list, adId));
  }

  /** Called after every saved change. A listener that throws is logged and ignored. */
  onChanged(listener: (list: Wishlist) => void): void {
    this.changedListeners.push(listener);
  }

  private now(): string {
    return this.clock().toISOString();
  }

  /** Waits for the changes before it, then builds the next list from the list as it is then and saves it. */
  private change(build: (list: Wishlist) => Wishlist): Promise<Wishlist> {
    return this.enqueue(async () => {
      if (!this.available) throw new WishlistUnavailableError();
      return structuredClone(await this.saveAndKeep(build(this.list)));
    });
  }

  /** The same for the checker: while unavailable, there is nothing to do and nothing is saved. */
  private async changeIfAvailable(build: (list: Wishlist) => Wishlist): Promise<void> {
    await this.enqueue(async () => {
      if (this.available) await this.saveAndKeep(build(this.list));
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** The new list is kept only after the store has it. If the store fails, nothing changed. */
  private async saveAndKeep(next: Wishlist): Promise<Wishlist> {
    await this.store.save(next);
    this.list = next;
    this.notifyChanged(next);
    return next;
  }

  private notifyChanged(list: Wishlist): void {
    for (const listener of this.changedListeners) {
      try {
        // A copy for each listener, so one cannot change what the next one sees.
        listener(structuredClone(list));
      } catch (error) {
        const kind = error instanceof Error ? error.name : 'unknown';
        this.log(`A listener of wishlist changes failed (${kind}).`);
      }
    }
  }
}
