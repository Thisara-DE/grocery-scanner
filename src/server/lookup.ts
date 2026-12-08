// Turns a scan into what the pantry knows about it: a household product, a catalog suggestion,
// or nothing. This file holds the shapes the API returns; the real catalog lookup arrives later
// and is added here, next to them.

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

/** Reads the barcode and looks nothing up. The stand-in until the catalog lookup exists. */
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
