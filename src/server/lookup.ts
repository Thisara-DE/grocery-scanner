// Turns a scan into what the pantry knows about it: a household product, a catalog suggestion,
// or nothing. A suggestion only pre-fills the add form; the server never saves it.

import { readBarcode, type BarcodeReading } from '../domain/barcode';
import type { ProductRecord } from '../domain/records';

/** Product details from an outside catalog. Only a suggestion: the household decides what to keep. */
export interface CatalogSuggestion {
  name: string;
  brand: string;
  net_quantity: number | null;
  net_unit: string;
  ingredients_text: string;
  allergens: string;
  source_type: 'product_database';
  source_ref: string;
}

export interface LookupResult {
  reading: BarcodeReading;
  status: 'household' | 'catalog' | 'not_found' | 'unavailable' | 'not_attempted';
  product: ProductRecord | null;
  suggestion: CatalogSuggestion | null;
}

export interface ProductLookup {
  /** `products` are the household's own products (from `PantryService.snapshot()`). */
  lookup(raw: string, products: ProductRecord[]): Promise<LookupResult>;
}

/** An outside catalog. `find` answers null for "not in the catalog". */
export interface CatalogClient {
  /** @throws CatalogUnavailableError when the catalog cannot be asked or its answer cannot be used. */
  find(code: string): Promise<CatalogSuggestion | null>;
}

/** The catalog could not give an answer (network, timeout, rate limit, bad response). */
export class CatalogUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CatalogUnavailableError';
  }
}

/** Reads the barcode and looks nothing up. Used by tests that do not care about the catalog. */
export function notAttemptedLookup(): ProductLookup {
  return {
    lookup: (raw) =>
      Promise.resolve({
        reading: readBarcode(raw),
        status: 'not_attempted',
        product: null,
        suggestion: null,
      }),
  };
}

/**
 * Household products first (no network), then the catalog, and only for a global code: a
 * restricted or unreadable scan is never sent to an outside service. Never throws.
 * With `catalog` null (no outside catalog, e.g. no internet) only the household list is used,
 * and a code it does not know is reported as not attempted.
 */
export function createProductLookup(catalog: CatalogClient | null): ProductLookup {
  return {
    async lookup(raw, products) {
      const reading = readBarcode(raw);
      const gtin14 = reading.gtin14;
      const result = (
        status: LookupResult['status'],
        product: ProductRecord | null = null,
        suggestion: CatalogSuggestion | null = null,
      ): LookupResult => ({ reading, status, product, suggestion });

      if (reading.scope !== 'global' || gtin14 === null || gtin14 === '') {
        return result('not_attempted');
      }

      // A product saved without a code has an empty gtin14, so it can never match here.
      const mine = products.find((product) => product.gtin14 !== '' && product.gtin14 === gtin14);
      if (mine) return result('household', mine);

      if (catalog === null) return result('not_attempted');

      try {
        const suggestion = await catalog.find(gtin14);
        return suggestion ? result('catalog', null, suggestion) : result('not_found');
      } catch {
        // Whatever went wrong, the scan itself still works: the user can fill the form by hand.
        return result('unavailable');
      }
    },
  };
}
