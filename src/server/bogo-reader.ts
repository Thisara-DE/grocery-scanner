// What the rest of the server knows about reading one ad page. The BOGO reading and its routes
// depend on this interface only, so a test can swap in a canned reader and never call Claude.

import type { FoundItem } from '../domain/bogo';

/** What one page showed. The dates are YYYY-MM-DD or null; `items` are already cleaned. */
export interface PageReading {
  validFrom: string | null;
  validTo: string | null;
  storeName: string | null;
  items: FoundItem[];
}

/** What the reader is told about a page. `today` is the household's date, YYYY-MM-DD. */
export interface PageContext {
  page: number;
  groups: readonly string[];
  today: string;
}

export interface PageReader {
  /** @throws BogoCallFailedError for this page; BogoUnavailableError when no page can be read now. */
  read(jpeg: Buffer, context: PageContext): Promise<PageReading>;
}

/**
 * This page could not be read, but another page may be fine (a refusal, an answer in the wrong
 * shape, a timeout, a request the API says is wrong). It counts as a try for the page.
 *
 * `kind` is 'request' when the API said the request itself is wrong (400, 413, 422). An empty
 * credit balance also arrives as a 400, so several of these in a row mean Claude is not working.
 * The message never holds text from the SDK or the model.
 */
export class BogoCallFailedError extends Error {
  constructor(
    message: string,
    readonly kind: 'request' | 'other',
  ) {
    super(message);
    this.name = 'BogoCallFailedError';
  }
}

/**
 * No page can be read right now (no key, no network, rejected key, a wrong model name, a rate
 * limit, an outage).
 *
 * `reason` is the one part that may be logged: the status and class name of the failure (for
 * example "401 AuthenticationError"), or the class name alone when there is no status. It never
 * holds text from the SDK or the model, so it cannot hold the key.
 */
export class BogoUnavailableError extends Error {
  constructor(
    message: string,
    readonly reason: string,
  ) {
    super(message);
    this.name = 'BogoUnavailableError';
  }
}

/** One ad item as the matcher sees it: text only, never the picture. */
export interface MatchItem {
  name: string;
  details: string;
}

/** One pantry product as the matcher sees it. `size` is "400 g" or '' when unknown. */
export interface MatchProduct {
  name: string;
  brand: string;
  variant: string;
  size: string;
}

export interface StockMatcher {
  /**
   * Which products are the same as, or similar to, each item, as positions in the two lists given.
   * Items with no match may be left out.
   * @throws BogoCallFailedError | BogoUnavailableError
   */
  match(
    items: readonly MatchItem[],
    products: readonly MatchProduct[],
  ): Promise<Array<{ item: number; same: number[]; similar: number[] }>>;
}

export interface WishChecker {
  /**
   * For each wish, the positions of the ad items that match it, as positions in the two lists given.
   * Wishes with no match may be left out.
   * @throws BogoCallFailedError | BogoUnavailableError
   */
  check(
    wishes: readonly string[],
    items: readonly MatchItem[],
  ): Promise<Array<{ wish: number; items: number[] }>>;
}
