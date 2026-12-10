import { describe, expect, it, vi } from 'vitest';
import type { ProductRecord } from '../domain/records';
import {
  CatalogUnavailableError,
  createProductLookup,
  notAttemptedLookup,
  type CatalogClient,
  type CatalogSuggestion,
} from './lookup';

const CHICKPEAS = '036000291452'; // a valid UPC-A, so a global code with gtin14 00036000291452
const CHICKPEAS_GTIN14 = '00036000291452';

describe('notAttemptedLookup', () => {
  it('reads the barcode and reports that no lookup was attempted', async () => {
    const result = await notAttemptedLookup().lookup(CHICKPEAS, []);

    expect(result.status).toBe('not_attempted');
    expect(result.product).toBeNull();
    expect(result.suggestion).toBeNull();
    expect(result.reading.raw).toBe(CHICKPEAS);
    expect(result.reading.gtin14).toBe(CHICKPEAS_GTIN14);
  });
});

const SUGGESTION: CatalogSuggestion = {
  name: 'Catalog chickpeas',
  brand: 'Goya',
  net_quantity: 425,
  net_unit: 'g',
  ingredients_text: '',
  allergens: '',
  source_type: 'product_database',
  source_ref: 'https://world.openfoodfacts.org/product/0036000291452',
};

function setup(find: (gtin14: string) => Promise<CatalogSuggestion | null>) {
  const findFake = vi.fn(find);
  const catalog: CatalogClient = { find: findFake };
  return { findFake, lookup: createProductLookup(catalog) };
}

function householdProduct(overrides: Partial<ProductRecord>): ProductRecord {
  return {
    product_id: 'prd_1',
    gtin14: CHICKPEAS_GTIN14,
    original_barcode: CHICKPEAS,
    barcode_scope: 'global',
    name: 'My chickpeas',
    brand: '',
    variant: '',
    category: '',
    category_source: '',
    ingredient_key: '',
    food_form: '',
    net_quantity: null,
    net_unit: '',
    drained_quantity: null,
    drained_unit: '',
    units_per_pack: null,
    ingredients_text: '',
    allergens: '',
    nutrition_json: '',
    storage_instructions: '',
    source_type: 'manual',
    source_ref: '',
    verified_at: '',
    ...overrides,
  };
}

describe('createProductLookup: the household list first', () => {
  it('returns the household product without asking the catalog', async () => {
    const { lookup, findFake } = setup(() => Promise.resolve(SUGGESTION));
    const mine = householdProduct({});

    const result = await lookup.lookup(CHICKPEAS, [mine]);

    expect(result.status).toBe('household');
    expect(result.product).toBe(mine);
    expect(result.suggestion).toBeNull();
    expect(findFake).not.toHaveBeenCalled();
  });

  it('takes the first product when several share the code', async () => {
    const { lookup } = setup(() => Promise.resolve(SUGGESTION));
    const first = householdProduct({ product_id: 'prd_1' });
    const second = householdProduct({ product_id: 'prd_2' });

    const result = await lookup.lookup(CHICKPEAS, [first, second]);

    expect(result.product).toBe(first);
  });

  it('does not match a product that has no code, or a different one', async () => {
    const { lookup, findFake } = setup(() => Promise.resolve(SUGGESTION));
    const products = [
      householdProduct({ product_id: 'prd_1', gtin14: '' }),
      householdProduct({ product_id: 'prd_2', gtin14: '00012345678905' }),
    ];

    const result = await lookup.lookup(CHICKPEAS, products);

    expect(result.status).toBe('catalog');
    expect(findFake).toHaveBeenCalledWith(CHICKPEAS_GTIN14);
  });
});

describe('createProductLookup: the catalog', () => {
  it('returns a catalog hit as a suggestion and no product', async () => {
    const { lookup } = setup(() => Promise.resolve(SUGGESTION));

    const result = await lookup.lookup(CHICKPEAS, []);

    expect(result.status).toBe('catalog');
    expect(result.product).toBeNull();
    expect(result.suggestion).toBe(SUGGESTION);
    expect(result.reading.gtin14).toBe(CHICKPEAS_GTIN14);
  });

  it('reports not_found when the catalog does not know the code', async () => {
    const { lookup } = setup(() => Promise.resolve(null));

    const result = await lookup.lookup(CHICKPEAS, []);

    expect(result.status).toBe('not_found');
    expect(result.suggestion).toBeNull();
  });

  it.each([
    ['CatalogUnavailableError', () => new CatalogUnavailableError('down')],
    ['any other error', () => new TypeError('bug')],
  ])('reports unavailable and does not throw on %s', async (_label, makeError) => {
    const { lookup } = setup(() => Promise.reject(makeError()));

    const result = await lookup.lookup(CHICKPEAS, []);

    expect(result.status).toBe('unavailable');
    expect(result.suggestion).toBeNull();
  });
});

describe('createProductLookup: codes that are never sent out', () => {
  it('does not look up a restricted (in-store) code', async () => {
    const { lookup, findFake } = setup(() => Promise.resolve(SUGGESTION));

    const result = await lookup.lookup('212345678992', []);

    expect(result.status).toBe('not_attempted');
    expect(result.reading.scope).toBe('restricted');
    expect(findFake).not.toHaveBeenCalled();
  });

  it('does not look up text that is not a barcode', async () => {
    const { lookup, findFake } = setup(() => Promise.resolve(SUGGESTION));

    const result = await lookup.lookup('hello', []);

    expect(result.status).toBe('not_attempted');
    expect(result.suggestion).toBeNull();
    expect(findFake).not.toHaveBeenCalled();
  });
});

describe('createProductLookup with no catalog (PRODUCT_LOOKUP=off)', () => {
  it('still finds a household product, and an unknown code is not_attempted, with no network', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const lookup = createProductLookup(null);
    const mine = householdProduct({});

    const known = await lookup.lookup(CHICKPEAS, [mine]);
    const unknown = await lookup.lookup(CHICKPEAS, []);

    expect(known.status).toBe('household');
    expect(known.product).toBe(mine);
    expect(unknown.status).toBe('not_attempted');
    expect(unknown.product).toBeNull();
    expect(unknown.suggestion).toBeNull();
    expect(unknown.reading.gtin14).toBe(CHICKPEAS_GTIN14);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
