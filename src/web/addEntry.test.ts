import { describe, expect, it } from 'vitest';
import { readBarcode } from '../domain/barcode';
import { AddCommandSchema, MAX_INGREDIENTS_LENGTH } from '../domain/commands';
import type { CatalogSuggestion, LookupResult } from '../server/lookup';
import { checkEntry, startEntry, startManualEntry } from './addEntry';

const BARCODE = '012345678905';
const OPERATION_ID = '5b0c6f6e-2d1e-4a55-9d2a-1f3f2f0b7a11';

function suggestion(ingredientsText: string): CatalogSuggestion {
  return {
    name: 'Chickpeas',
    brand: 'Acme',
    net_quantity: 400,
    net_unit: 'g',
    ingredients_text: ingredientsText,
    allergens: '',
    source_type: 'product_database',
    source_ref: 'off:012345678905',
  };
}

/** An entry opened from a catalog hit, the way the add page opens one after a scan. */
function catalogEntry(ingredientsText: string) {
  const result: LookupResult = {
    reading: readBarcode(BARCODE),
    status: 'catalog',
    product: null,
    suggestion: suggestion(ingredientsText),
  };
  return { ...startEntry({ operationId: OPERATION_ID, raw: BARCODE, result }), noDate: true };
}

function newProductOf(entry: ReturnType<typeof catalogEntry>) {
  const checked = checkEntry(entry, 'initial_count', 'Kitchen Pantry');
  if (!checked.ok) throw new Error(`entry was refused: ${JSON.stringify(checked.errors)}`);
  const { product } = checked.command;
  if (!('newProduct' in product)) throw new Error('expected a new product');
  return { command: checked.command, newProduct: product.newProduct };
}

describe('ingredients from the catalog', () => {
  it("a catalog suggestion's ingredients are sent with the new product", () => {
    const { newProduct } = newProductOf(catalogEntry('Chickpeas, water, salt'));
    expect(newProduct.ingredientsText).toBe('Chickpeas, water, salt');
  });

  it('a hand-typed product sends no ingredientsText', () => {
    const entry = { ...startManualEntry(OPERATION_ID), noDate: true };
    if (entry.product.kind !== 'new') throw new Error('expected a new product');
    entry.product = { ...entry.product, name: 'Loose carrots' };

    const { newProduct } = newProductOf(entry);
    expect(newProduct).not.toHaveProperty('ingredientsText');
  });

  it('a catalog suggestion with no ingredients sends no ingredientsText', () => {
    const { newProduct } = newProductOf(catalogEntry(''));
    expect(newProduct).not.toHaveProperty('ingredientsText');
  });

  it('ingredients longer than 4000 characters are cut to 4000, and the add is still valid', () => {
    const entry = catalogEntry('x'.repeat(5000));
    const { command, newProduct } = newProductOf(entry);

    expect(AddCommandSchema.safeParse(command).success).toBe(true);
    expect(newProduct.ingredientsText).toHaveLength(MAX_INGREDIENTS_LENGTH);
    expect(MAX_INGREDIENTS_LENGTH).toBe(4000);
  });
});

describe('the place', () => {
  it('refuses a place that is not a house place, and an empty one, with "Choose a place"', () => {
    for (const place of ['Garage shelf', '']) {
      const checked = checkEntry(catalogEntry(''), 'initial_count', place);
      expect(checked.ok).toBe(false);
      if (!checked.ok) expect(checked.errors.location).toBe('Choose a place');
    }
  });
});
