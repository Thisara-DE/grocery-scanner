// The public Open Food Facts catalog (API v3), checked on 2026-12-09 against
// https://openfoodfacts.github.io/openfoodfacts-server/api/ and live answers. A v3 answer says
// "success" or "failure" in `status`, and `result.id` names the outcome (for example
// "product_not_found"). The same `status` field was a number in v2.

import { z } from 'zod';
import { CatalogUnavailableError, type CatalogClient, type CatalogSuggestion } from './lookup';

const OFF_BASE_URL = 'https://world.openfoodfacts.org';
const OFF_FIELDS =
  'product_name,brands,product_quantity,product_quantity_unit,ingredients_text,allergens_tags';
const REQUEST_TIMEOUT_MS = 5000;
const CACHE_MS = 24 * 60 * 60 * 1000;
// Open Food Facts allows 15 product reads per minute per IP address.
const RATE_LIMIT_CALLS = 15;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;

const APP_UNITS = new Set(['g', 'kg', 'oz', 'lb', 'ml', 'l', 'fl_oz', 'count']);

// Everything in the answer is untrusted. A field of the wrong type is treated as missing
// (`.catch`), but a body that is not an object, or whose `product` is not an object, is rejected.
const looseText = z.union([z.string(), z.number()]).optional().catch(undefined);
const OffBodySchema = z.object({
  status: z.string().optional().catch(undefined), // "success", "success_with_warnings" or "failure"
  result: z
    .object({ id: z.string().optional().catch(undefined) })
    .optional()
    .catch(undefined),
  product: z
    .object({
      product_name: looseText,
      brands: looseText,
      product_quantity: looseText,
      product_quantity_unit: looseText,
      ingredients_text: looseText,
      allergens_tags: z.array(z.unknown()).optional().catch(undefined),
    })
    .optional(),
});
type OffProduct = NonNullable<z.infer<typeof OffBodySchema>['product']>;

type CacheEntry = { suggestion: CatalogSuggestion | null; expiresAt: number };

/**
 * Asks Open Food Facts about a GTIN-14. Answers and misses are cached for 24 hours; a failure is
 * never cached. Real network calls are limited to 15 per rolling minute, the limit Open Food
 * Facts documents; cache hits are free.
 */
export function createOpenFoodFactsClient(deps: {
  fetch: typeof fetch;
  now: () => number;
  userAgent: string;
}): CatalogClient {
  const cache = new Map<string, CacheEntry>();
  let callTimes: number[] = []; // when each recent network call started

  /** Records a call and returns true, or returns false when the minute's budget is spent. */
  function takeRateLimitSlot(): boolean {
    const now = deps.now();
    callTimes = callTimes.filter((time) => time > now - RATE_LIMIT_WINDOW_MS);
    if (callTimes.length >= RATE_LIMIT_CALLS) return false;
    callTimes.push(now); // recorded before the request, so overlapping lookups count too
    return true;
  }

  async function ask(code: string): Promise<CatalogSuggestion | null> {
    const url = `${OFF_BASE_URL}/api/v3/product/${code}?fields=${OFF_FIELDS}`;
    const response = await deps.fetch(url, {
      // An app name and version, plus the app's public address if it has one: no personal
      // details, no cookies.
      headers: { 'User-Agent': deps.userAgent, Accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.status === 404) return null; // an unknown product answers 404 with a failure body
    if (!response.ok)
      throw new CatalogUnavailableError(`Catalog answered HTTP ${response.status}.`);

    const body = OffBodySchema.safeParse(await response.json());
    if (!body.success) throw new CatalogUnavailableError('Catalog sent an unexpected answer.');
    // An unknown product can also come as HTTP 200 with this result.
    if (body.data.result?.id === 'product_not_found') return null;
    if (body.data.status === 'failure') {
      throw new CatalogUnavailableError(
        `Catalog reported a failure: ${body.data.result?.id ?? 'no reason given'}.`,
      );
    }
    if (!body.data.product) throw new CatalogUnavailableError('Catalog sent no product.');

    return toSuggestion(body.data.product, code);
  }

  return {
    async find(gtin14) {
      const code = toCatalogCode(gtin14);

      const cached = cache.get(code);
      if (cached && deps.now() < cached.expiresAt) return cached.suggestion;

      if (!takeRateLimitSlot()) {
        throw new CatalogUnavailableError('Too many catalog calls in the last minute.');
      }
      const startedAt = deps.now();
      let suggestion: CatalogSuggestion | null;
      try {
        suggestion = await ask(code);
      } catch (error) {
        if (error instanceof CatalogUnavailableError) throw error;
        // A network error, a timeout (AbortSignal.timeout) or a body that is not JSON.
        throw new CatalogUnavailableError('Could not reach the catalog.', { cause: error });
      }
      cache.set(code, { suggestion, expiresAt: startedAt + CACHE_MS });
      return suggestion;
    },
  };
}

/**
 * The User-Agent Open Food Facts asks for: the app name and version, plus a URL where its
 * operators can be reached when the app has a public address.
 */
export function catalogUserAgent(version: string, publicUrl: string | null): string {
  const base = `PantryPWA/${version}`;
  return publicUrl === null ? base : `${base} (+${publicUrl})`;
}

// Open Food Facts keys products by EAN-13, so a GTIN-14 that is an EAN-13 with a leading zero is
// sent without it. Any other GTIN-14 is sent as its 14 digits.
function toCatalogCode(gtin14: string): string {
  return gtin14.startsWith('0') ? gtin14.slice(1) : gtin14;
}

function toSuggestion(product: OffProduct, code: string): CatalogSuggestion | null {
  const name = text(product.product_name);
  if (name === '') return null; // a suggestion without a name is no use to the form

  return {
    name,
    brand: text(product.brands).split(',')[0]?.trim() ?? '',
    net_quantity: positiveNumber(product.product_quantity),
    net_unit: appUnit(text(product.product_quantity_unit)),
    ingredients_text: text(product.ingredients_text),
    allergens: allergenList(product.allergens_tags),
    source_type: 'product_database',
    source_ref: `${OFF_BASE_URL}/product/${code}`,
  };
}

function text(value: string | number | undefined): string {
  return value === undefined ? '' : String(value).trim();
}

// v3 sends the quantity as a number (425), v2 sent a string ("425"); anything that is not a
// positive, finite number is unknown rather than guessed.
function positiveNumber(value: string | number | undefined): number | null {
  if (value === undefined || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function appUnit(unit: string): string {
  const lower = unit.toLowerCase();
  return APP_UNITS.has(lower) ? lower : '';
}

// Tags look like "en:milk"; the language prefix is dropped to leave "milk".
function allergenList(tags: unknown[] | undefined): string {
  return (tags ?? [])
    .filter((tag): tag is string => typeof tag === 'string')
    .map((tag) => tag.replace(/^[a-z]{2,3}:/i, '').trim())
    .filter((tag) => tag !== '')
    .join(', ');
}
