import { describe, expect, it, vi } from 'vitest';
import { isValidCheckDigit } from '../domain/barcode';
import { CatalogUnavailableError, createProductLookup } from './lookup';
import { catalogUserAgent, createOpenFoodFactsClient } from './open-food-facts';

const CHICKPEAS = '036000291452'; // a valid UPC-A, so a global code with gtin14 00036000291452
const CHICKPEAS_GTIN14 = '00036000291452';
const CHICKPEAS_OFF_CODE = '0036000291452'; // the same code as Open Food Facts' 13-digit key

// Responses shaped like the live Open Food Facts API v3 answers seen on 2026-12-09: a `status` of
// "success" or "failure", a `result` with an id, and a `product` holding only the fields asked for.
// The quantity is a number.
const FOUND_BODY = {
  code: CHICKPEAS_OFF_CODE,
  errors: [],
  warnings: [],
  status: 'success',
  result: { id: 'product_found', name: 'Product found', lc_name: 'Product found' },
  product: {
    product_name: '  Organic Chickpeas ',
    brands: 'Goya, Other Brand',
    product_quantity: 425,
    product_quantity_unit: 'g',
    ingredients_text: 'Chickpeas, water, salt',
    allergens_tags: ['en:sesame-seeds', 'fr:lait'],
  },
};
const NOT_FOUND_BODY = {
  code: CHICKPEAS_OFF_CODE,
  errors: [{ message: { id: 'product_not_found' } }],
  warnings: [],
  status: 'failure',
  result: { id: 'product_not_found', name: 'Product not found', lc_name: 'Product not found' },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** A clock the test moves by hand, so no test waits for real time. */
function fakeClock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

type FakeFetch = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

function setup(respond: FakeFetch = () => Promise.resolve(jsonResponse(FOUND_BODY))) {
  const fetchFake = vi.fn(respond);
  const clock = fakeClock();
  const catalog = createOpenFoodFactsClient({
    fetch: fetchFake as unknown as typeof fetch,
    now: clock.now,
    userAgent: 'PantryPWA/0.1.0',
  });
  return { fetchFake, clock, catalog, lookup: createProductLookup(catalog) };
}

/** A valid, global EAN-13 for number n (prefix 590 is neither restricted nor in-store). */
function ean13(n: number): string {
  const body = `590${String(n).padStart(9, '0')}`;
  for (let check = 0; check <= 9; check++) {
    if (isValidCheckDigit(body + check)) return body + check;
  }
  throw new Error('unreachable: one check digit always fits');
}

describe('Open Food Facts client: the request', () => {
  it('asks API v3 for the code with the fields list', async () => {
    const { lookup, fetchFake } = setup();

    await lookup.lookup(CHICKPEAS, []);

    const [url] = fetchFake.mock.calls[0] ?? [];
    expect(url).toBe(
      `https://world.openfoodfacts.org/api/v3/product/${CHICKPEAS_OFF_CODE}` +
        '?fields=product_name,brands,product_quantity,product_quantity_unit,ingredients_text,allergens_tags',
    );
  });

  it('sends the 14 digits when the GTIN-14 does not start with zero', async () => {
    const { catalog, fetchFake } = setup();

    await catalog.find('10036000291459'); // packaging indicator 1: not an EAN-13 with a zero

    const [url] = fetchFake.mock.calls[0] ?? [];
    expect(String(url)).toContain('/api/v3/product/10036000291459?');
  });

  it('sends the User-Agent it was given', async () => {
    const { lookup, fetchFake } = setup();

    await lookup.lookup(CHICKPEAS, []);

    const init = fetchFake.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('User-Agent')).toBe('PantryPWA/0.1.0');
  });

  it('carries only the User-Agent and Accept headers, with a 5 second timeout', async () => {
    const { lookup, fetchFake } = setup();

    await lookup.lookup(CHICKPEAS, []);

    const init = fetchFake.mock.calls[0]?.[1];
    expect(init?.headers).toEqual({ 'User-Agent': 'PantryPWA/0.1.0', Accept: 'application/json' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.credentials).toBeUndefined();
  });
});

describe('Open Food Facts client: reading the answer', () => {
  it('maps a found product to a suggestion', async () => {
    const { lookup } = setup();

    const result = await lookup.lookup(CHICKPEAS, []);

    expect(result.status).toBe('catalog');
    expect(result.product).toBeNull();
    expect(result.suggestion).toEqual({
      name: 'Organic Chickpeas',
      brand: 'Goya',
      net_quantity: 425,
      net_unit: 'g',
      ingredients_text: 'Chickpeas, water, salt',
      allergens: 'sesame-seeds, lait',
      source_type: 'product_database',
      source_ref: `https://world.openfoodfacts.org/product/${CHICKPEAS_OFF_CODE}`,
    });
  });

  it('reads a numeric quantity', async () => {
    const { catalog } = setup();

    expect((await catalog.find(CHICKPEAS_GTIN14))?.net_quantity).toBe(425);
  });

  it('accepts a numeric quantity and fills missing fields with unknowns', async () => {
    const { lookup } = setup(() =>
      Promise.resolve(
        jsonResponse({
          status: 'success',
          product: { product_name: 'Beans', product_quantity: 2.5 },
        }),
      ),
    );

    const result = await lookup.lookup(CHICKPEAS, []);

    expect(result.suggestion).toMatchObject({
      name: 'Beans',
      brand: '',
      net_quantity: 2.5,
      net_unit: '',
      ingredients_text: '',
      allergens: '',
    });
  });

  it.each([['0'], ['-3'], ['abc'], [''], ['Infinity']])(
    'treats the quantity %j as unknown',
    async (quantity) => {
      const { lookup } = setup(() =>
        Promise.resolve(
          jsonResponse({
            status: 'success',
            product: { product_name: 'Beans', product_quantity: quantity },
          }),
        ),
      );

      const result = await lookup.lookup(CHICKPEAS, []);

      expect(result.suggestion?.net_quantity).toBeNull();
    },
  );

  it.each([
    ['g', 'g'],
    ['ML', 'ml'],
    ['l', 'l'],
    ['fl_oz', 'fl_oz'],
    ['stone', ''],
    [42, ''],
  ])('maps the unit %j to %j', async (sent, expected) => {
    const { lookup } = setup(() =>
      Promise.resolve(
        jsonResponse({
          status: 'success',
          product: { product_name: 'Beans', product_quantity_unit: sent },
        }),
      ),
    );

    const result = await lookup.lookup(CHICKPEAS, []);

    expect(result.suggestion?.net_unit).toBe(expected);
  });

  it('ignores fields of the wrong type instead of failing', async () => {
    const { lookup } = setup(() =>
      Promise.resolve(
        jsonResponse({
          status: 'success',
          product: {
            product_name: 'Beans',
            brands: { not: 'text' },
            ingredients_text: ['wrong'],
            allergens_tags: 'en:milk',
          },
        }),
      ),
    );

    const result = await lookup.lookup(CHICKPEAS, []);

    expect(result.suggestion).toMatchObject({
      name: 'Beans',
      brand: '',
      ingredients_text: '',
      allergens: '',
    });
  });

  it('is not found when the product has no name', async () => {
    const { lookup } = setup(() =>
      Promise.resolve(jsonResponse({ status: 'success', product: { product_name: '   ' } })),
    );

    const result = await lookup.lookup(CHICKPEAS, []);

    expect(result.status).toBe('not_found');
    expect(result.suggestion).toBeNull();
  });

  it('is not found for HTTP 404 with a failure body', async () => {
    const { catalog, fetchFake } = setup(() => Promise.resolve(jsonResponse(NOT_FOUND_BODY, 404)));

    expect(await catalog.find(CHICKPEAS_GTIN14)).toBeNull();
    expect(await catalog.find(CHICKPEAS_GTIN14)).toBeNull();
    expect(fetchFake).toHaveBeenCalledTimes(1); // the miss is cached
  });

  it('is not found for HTTP 200 with result product_not_found', async () => {
    const { catalog } = setup(() => Promise.resolve(jsonResponse(NOT_FOUND_BODY)));

    expect(await catalog.find(CHICKPEAS_GTIN14)).toBeNull();
  });

  it('accepts success_with_warnings when a product is present', async () => {
    const { catalog } = setup(() =>
      Promise.resolve(
        jsonResponse({
          ...FOUND_BODY,
          status: 'success_with_warnings',
          warnings: [{ message: { id: 'some_warning' } }],
        }),
      ),
    );

    expect(await catalog.find(CHICKPEAS_GTIN14)).toMatchObject({ name: 'Organic Chickpeas' });
  });
});

describe('Open Food Facts client: when the catalog cannot be used', () => {
  it('is unavailable when fetch rejects', async () => {
    const { lookup } = setup(() => Promise.reject(new TypeError('network down')));

    const result = await lookup.lookup(CHICKPEAS, []);

    expect(result.status).toBe('unavailable');
    expect(result.suggestion).toBeNull();
  });

  it('is unavailable when the request times out', async () => {
    const { lookup } = setup(() =>
      Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError')),
    );

    expect((await lookup.lookup(CHICKPEAS, [])).status).toBe('unavailable');
  });

  it.each([[500], [503], [429], [403]])('is unavailable on HTTP %i', async (status) => {
    const { lookup } = setup(() => Promise.resolve(jsonResponse({}, status)));

    expect((await lookup.lookup(CHICKPEAS, [])).status).toBe('unavailable');
  });

  it.each([
    ['not JSON', () => new Response('<html>oops</html>', { status: 200 })],
    ['an array', () => jsonResponse([1, 2, 3])],
    ['null', () => jsonResponse(null)],
    ['a product that is not an object', () => jsonResponse({ status: 'success', product: 'nope' })],
    ['no product at all', () => jsonResponse({ status: 'success' })],
  ])('is unavailable when the body is %s', async (_label, makeResponse) => {
    const { lookup } = setup(() => Promise.resolve(makeResponse()));

    expect((await lookup.lookup(CHICKPEAS, [])).status).toBe('unavailable');
  });

  it('is unavailable for a failure that is not "not found"', async () => {
    const { catalog } = setup(() =>
      Promise.resolve(
        jsonResponse({ status: 'failure', result: { id: 'something_else' }, errors: [] }),
      ),
    );

    await expect(catalog.find(CHICKPEAS_GTIN14)).rejects.toBeInstanceOf(CatalogUnavailableError);
  });

  it('is unavailable for a success without a product', async () => {
    const { catalog } = setup(() =>
      Promise.resolve(jsonResponse({ status: 'success', result: { id: 'product_found' } })),
    );

    await expect(catalog.find(CHICKPEAS_GTIN14)).rejects.toBeInstanceOf(CatalogUnavailableError);
  });

  it('does not remember an unavailable answer', async () => {
    let calls = 0;
    const { lookup, fetchFake } = setup(() => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new TypeError('network down'))
        : Promise.resolve(jsonResponse(FOUND_BODY));
    });

    const first = await lookup.lookup(CHICKPEAS, []);
    const second = await lookup.lookup(CHICKPEAS, []);

    expect(first.status).toBe('unavailable');
    expect(second.status).toBe('catalog');
    expect(fetchFake).toHaveBeenCalledTimes(2);
  });

  it('throws CatalogUnavailableError from the client itself', async () => {
    const { catalog } = setup(() => Promise.reject(new TypeError('network down')));

    await expect(catalog.find(CHICKPEAS_GTIN14)).rejects.toBeInstanceOf(CatalogUnavailableError);
  });
});

describe('Open Food Facts client: cache', () => {
  it('answers a repeat lookup of a hit from memory', async () => {
    const { lookup, fetchFake } = setup();

    const first = await lookup.lookup(CHICKPEAS, []);
    const second = await lookup.lookup(CHICKPEAS, []);

    expect(second.suggestion).toEqual(first.suggestion);
    expect(fetchFake).toHaveBeenCalledTimes(1);
  });

  it('remembers a not-found answer too', async () => {
    const { lookup, fetchFake } = setup(() => Promise.resolve(jsonResponse(NOT_FOUND_BODY, 404)));

    await lookup.lookup(CHICKPEAS, []);
    const second = await lookup.lookup(CHICKPEAS, []);

    expect(second.status).toBe('not_found');
    expect(fetchFake).toHaveBeenCalledTimes(1);
  });

  it('asks again after 24 hours', async () => {
    const { lookup, fetchFake, clock } = setup();

    await lookup.lookup(CHICKPEAS, []);
    clock.advance(24 * 60 * 60 * 1000 - 1);
    await lookup.lookup(CHICKPEAS, []);
    expect(fetchFake).toHaveBeenCalledTimes(1);

    clock.advance(1);
    await lookup.lookup(CHICKPEAS, []);
    expect(fetchFake).toHaveBeenCalledTimes(2);
  });
});

describe('Open Food Facts client: rate limit', () => {
  it('refuses the 16th distinct code within 60 seconds without calling fetch', async () => {
    const { lookup, fetchFake } = setup();

    for (let n = 1; n <= 15; n++) {
      expect((await lookup.lookup(ean13(n), [])).status).toBe('catalog');
    }
    const sixteenth = await lookup.lookup(ean13(16), []);

    expect(sixteenth.status).toBe('unavailable');
    expect(fetchFake).toHaveBeenCalledTimes(15);
  });

  it('does not count cache hits', async () => {
    const { lookup, fetchFake } = setup();

    for (let n = 1; n <= 20; n++) {
      await lookup.lookup(ean13(1), []);
    }

    expect(fetchFake).toHaveBeenCalledTimes(1);
    expect((await lookup.lookup(ean13(2), [])).status).toBe('catalog');
  });

  it('counts failed calls, because they still reached the network', async () => {
    const { lookup, fetchFake } = setup(() => Promise.reject(new TypeError('network down')));

    for (let n = 1; n <= 16; n++) {
      await lookup.lookup(ean13(n), []);
    }

    expect(fetchFake).toHaveBeenCalledTimes(15);
  });

  it('allows a new call once the oldest one is 60 seconds old', async () => {
    const { lookup, fetchFake, clock } = setup();

    for (let n = 1; n <= 15; n++) {
      await lookup.lookup(ean13(n), []);
      clock.advance(1000); // calls at t = 0, 1, ... 14 seconds; now t = 15 s
    }
    expect((await lookup.lookup(ean13(16), [])).status).toBe('unavailable');

    clock.advance(45_000); // t = 60 s: the first call (t = 0) has just left the window
    expect((await lookup.lookup(ean13(16), [])).status).toBe('catalog');
    expect(fetchFake).toHaveBeenCalledTimes(16);

    // The second call (t = 1 s) is still inside the window, so 15 calls are in it again.
    expect((await lookup.lookup(ean13(17), [])).status).toBe('unavailable');
  });
});

describe('catalogUserAgent', () => {
  it('names the app and version, and the public address when there is one', () => {
    expect(catalogUserAgent('0.1.0', 'https://pantry.example')).toBe(
      'PantryPWA/0.1.0 (+https://pantry.example)',
    );
  });

  it('is only the app name and version without a public address', () => {
    expect(catalogUserAgent('0.1.0', null)).toBe('PantryPWA/0.1.0');
  });
});
