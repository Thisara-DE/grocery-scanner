// The single write path into the saved weekly ad, like PantryService is for the pantry. Every
// change runs one at a time through a queue: check, change, save, then swap in the new ad. Reads
// (`current`) never wait and never see a half-finished change.
//
// Nothing here can stop the pantry: the ad has its own store, and a failure in it is reported to
// the one caller that asked for the change.

import { applyMatches, markItem, removeItem, type BogoAd, type ItemMatch } from '../domain/bogo';
import { errorCode } from './file-store';
import type { BogoStore } from './bogo-store';

/** The change named an ad that is no longer the saved one. */
export class AdReplacedError extends Error {
  constructor() {
    super('That ad has been replaced by a newer one');
    this.name = 'AdReplacedError';
  }
}

export class BogoService {
  private ad: BogoAd | null = null;
  // Each change waits for the one before it. The tail never rejects, so one failure cannot block
  // the changes behind it.
  private queue: Promise<unknown> = Promise.resolve();
  private readonly changedListeners: Array<(ad: BogoAd) => void> = [];

  constructor(
    private readonly store: BogoStore,
    private readonly clock: () => Date,
    private readonly log: (line: string) => void = (line) => console.error(line),
  ) {}

  /** Loads the saved ad. Never rejects: whatever goes wrong, the app starts with no ad. */
  async init(): Promise<void> {
    try {
      this.ad = await this.store.load();
    } catch (error) {
      this.ad = null;
      // The kind of failure only (such as EACCES): an error's message could quote the file.
      const kind = errorCode(error) ?? (error instanceof Error ? error.name : 'unknown');
      this.log(`The saved BOGO ad could not be loaded (${kind}). Starting with no ad.`);
    }
  }

  /** The saved ad as a copy: changing it changes nothing. */
  current(): BogoAd | null {
    return structuredClone(this.ad);
  }

  /** Saves a new ad in place of the saved one, with its To buy list. */
  replace(ad: BogoAd): Promise<BogoAd> {
    return this.change(() => structuredClone(ad));
  }

  mark(
    adId: string,
    itemId: string,
    change: { toBuy?: boolean; bought?: boolean },
  ): Promise<BogoAd> {
    // An unknown item throws a BogoRuleError, which goes on to the caller.
    return this.change((ad) => markItem(this.requireAd(ad, adId), itemId, change, this.now()));
  }

  remove(adId: string, itemId: string): Promise<BogoAd> {
    return this.change((ad) => removeItem(this.requireAd(ad, adId), itemId));
  }

  /** Stores what the matcher found. For an ad that was replaced meanwhile, it does nothing. */
  async recordMatches(
    adId: string,
    matches: readonly ItemMatch[],
    seen: readonly string[],
  ): Promise<void> {
    await this.changeIfCurrent(adId, (ad) => applyMatches(ad, matches, seen, this.now()));
  }

  /** Stores that the matcher stopped trying. For an ad that was replaced meanwhile, it does nothing. */
  async recordMatchGaveUp(adId: string): Promise<void> {
    await this.changeIfCurrent(adId, (ad) => ({ ...ad, matchGaveUp: true }));
  }

  /** Called after every saved change. A listener that throws is logged and ignored. */
  onChanged(listener: (ad: BogoAd) => void): void {
    this.changedListeners.push(listener);
  }

  private now(): string {
    return this.clock().toISOString();
  }

  private requireAd(ad: BogoAd | null, adId: string): BogoAd {
    if (ad === null || ad.id !== adId) throw new AdReplacedError();
    return ad;
  }

  /** Waits for the changes before it, then builds the next ad from the ad as it is then and saves it. */
  private change(build: (ad: BogoAd | null) => BogoAd): Promise<BogoAd> {
    return this.enqueue(async () => structuredClone(await this.saveAndKeep(build(this.ad))));
  }

  /** The same for the matcher: if its ad was replaced meanwhile, there is nothing to do. */
  private async changeIfCurrent(adId: string, build: (ad: BogoAd) => BogoAd): Promise<void> {
    await this.enqueue(async () => {
      if (this.ad !== null && this.ad.id === adId) await this.saveAndKeep(build(this.ad));
    });
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** The new ad is kept only after the store has it. If the store fails, nothing changed. */
  private async saveAndKeep(next: BogoAd): Promise<BogoAd> {
    await this.store.save(next);
    this.ad = next;
    this.notifyChanged(next);
    return next;
  }

  private notifyChanged(ad: BogoAd): void {
    for (const listener of this.changedListeners) {
      try {
        // A copy for each listener, so one cannot change what the next one sees.
        listener(structuredClone(ad));
      } catch (error) {
        const kind = error instanceof Error ? error.name : 'unknown';
        this.log(`A listener of BOGO ad changes failed (${kind}).`);
      }
    }
  }
}
