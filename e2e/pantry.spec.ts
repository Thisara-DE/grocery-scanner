// The critical paths, in a real browser against the built app (see playwright.config.ts).
//
// Both projects (desktop and phone) run every test, each on its own server and its own empty
// pantry. Inside one project the tests share a pantry, so each test uses a product of its own
// (a distinct name and barcode) and never depends on what another test left behind.

import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';

// Real, valid barcodes (the last digit is a correct check digit), one per product below.
const CHICKPEAS_BARCODE = '036000291452';
const LENTILS_BARCODE = '012345678905';
const BLACK_BEANS_BARCODE = '5901234123457';
const FROZEN_PEAS_BARCODE = '4006381333931';
const CANNED_CORN_BARCODE = '5449000000996';
const RICE_BARCODE = '9780201379624';
const SOUP_BARCODE = '4012345678901';

interface Lot {
  quantity: number;
  /** The best before month, as typed ('6') and as the pantry shows it ('Jun'). */
  month: { number: string; short: string };
  year: string;
}

const JUNE_2027: Omit<Lot, 'quantity'> = { month: { number: '6', short: 'Jun' }, year: '2027' };
const MARCH_2028: Omit<Lot, 'quantity'> = { month: { number: '3', short: 'Mar' }, year: '2028' };

/** Types a code into the barcode field and presses Enter, the way a scanner does. */
async function scan(page: Page, code: string): Promise<void> {
  const field = page.getByLabel('Scan or type a barcode');
  await field.pressSequentially(code);
  await field.press('Enter');
}

/**
 * Adds one lot on the add page: scans the code, names the product (unless it is a repeat of one
 * already added), fills in quantity and best before month, and confirms. Waits until the page
 * says it saved.
 */
async function addLot(
  page: Page,
  name: string,
  barcode: string,
  lot: Lot,
  isRepeat: boolean,
): Promise<void> {
  await scan(page, barcode);
  if (isRepeat) {
    // The household already has this product, so the page names it and asks for no name.
    await expect(page.getByText('Already in your pantry list')).toBeVisible();
    await expect(page.getByLabel('Name', { exact: true })).toHaveCount(0);
  } else {
    // The e2e server has no catalog (PRODUCT_LOOKUP=off), so a new product is named by hand.
    await page.getByLabel('Name', { exact: true }).fill(name);
  }

  await page.getByLabel('Quantity', { exact: true }).fill(String(lot.quantity));
  await page.getByRole('button', { name: 'Add a date' }).click();
  const date = page.getByRole('group', { name: 'Date 1' });
  await date.getByLabel('Precision').selectOption('month');
  await date.getByRole('textbox', { name: 'Year' }).fill(lot.year);
  await date.getByRole('textbox', { name: 'Month' }).fill(lot.month.number);
  await page.getByRole('button', { name: 'Confirm' }).click();

  await expect(
    page.getByText(`Saved: ${lot.quantity} x ${name}, Best before ${lot.month.short} ${lot.year}`),
  ).toBeVisible();
}

/** Opens the add page and adds a June 2027 lot of 2, then a March 2028 lot of 3, of one product. */
async function addTwoLots(page: Page, name: string, barcode: string): Promise<void> {
  await page.goto('/add');
  await page.getByLabel('Location', { exact: true }).selectOption('Kitchen Pantry');
  await addLot(page, name, barcode, { quantity: 2, ...JUNE_2027 }, false);
  await addLot(page, name, barcode, { quantity: 3, ...MARCH_2028 }, true);
}

/** The Current stock table. It is a real table on a desktop and stacked cards on a phone. */
function stockTable(page: Page): Locator {
  return page.getByRole('table', { name: 'Current stock' });
}

/**
 * The table row of one product. A product with one entry has its name as a link; one with several
 * has a button named "<name> <n> entries". Either way the row is found by that name.
 */
function stockRow(page: Page, name: string): Locator {
  const nameLink = page.getByRole('link', { name, exact: true });
  const entriesButton = page.getByRole('button', { name: new RegExp(`^${name} \\d+ entries$`) });
  return stockTable(page)
    .getByRole('row')
    .filter({ has: nameLink.or(entriesButton) });
}

/** A cell of a row, found by its column heading. A phone's card shows the same cell as a line. */
function cell(row: Locator, heading: string): Locator {
  return row.locator(`td[data-label="${heading}"]`);
}

/** Opens a row's list of entries, the way a person does: the button in its Product cell. */
async function openEntries(row: Locator): Promise<Locator> {
  await row.getByRole('button', { name: /entries$/ }).click();
  return row.getByRole('list');
}

/** The phone shows the place filter as a dropdown, a desktop as a row of buttons. */
function isPhone(page: Page): boolean {
  return (page.viewportSize()?.width ?? Infinity) < 640;
}

async function choosePlace(page: Page, place: string): Promise<void> {
  if (isPhone(page)) {
    await page.getByLabel('Place', { exact: true }).selectOption({ label: place });
  } else {
    await page.getByRole('group', { name: 'Place' }).getByRole('button', { name: place }).click();
  }
}

async function expectPlaceChosen(page: Page, place: string): Promise<void> {
  if (isPhone(page)) {
    const chosen = page.getByLabel('Place', { exact: true }).locator('option:checked');
    await expect(chosen).toHaveText(place);
  } else {
    const button = page.getByRole('group', { name: 'Place' }).getByRole('button', { name: place });
    await expect(button).toHaveAttribute('aria-pressed', 'true');
  }
}

/** Adds one lot of 1 of a new product in the given place, on the add page. */
async function addProduct(page: Page, name: string, barcode: string, place: string): Promise<void> {
  await page.goto('/add');
  await page.getByLabel('Location', { exact: true }).selectOption(place);
  await addLot(page, name, barcode, { quantity: 1, ...JUNE_2027 }, false);
}

test('adding two lots of one scanned product shows one row with 5 in stock and two entries', async ({
  page,
}) => {
  await addTwoLots(page, 'Chickpeas', CHICKPEAS_BARCODE);

  await page.getByRole('link', { name: 'Back to the pantry' }).click();

  const chickpeas = stockRow(page, 'Chickpeas');
  await expect(chickpeas).toHaveCount(1);
  await expect(cell(chickpeas, 'Quantity')).toHaveText('5');
  await expect(cell(chickpeas, 'Place')).toHaveText('Kitchen Pantry');
  await expect(cell(chickpeas, 'Earliest date')).toContainText('Best before Jun 2027');

  const entries = await openEntries(chickpeas);
  await expect(entries.getByRole('listitem')).toHaveCount(2);
  await expect(entries.getByText('Best before Jun 2027')).toBeVisible();
  await expect(entries.getByText('Best before Mar 2028')).toBeVisible();
});

test('using one from the June group leaves 4 in total, and undo brings it back to 5', async ({
  page,
}) => {
  await addTwoLots(page, 'Lentils', LENTILS_BARCODE);
  await page.goto('/');
  await expect(cell(stockRow(page, 'Lentils'), 'Quantity')).toHaveText('5');

  // Use one from the June 2027 group.
  const entries = await openEntries(stockRow(page, 'Lentils'));
  await entries.getByRole('link', { name: /Best before Jun 2027/ }).click();
  await page.getByLabel('Quantity', { exact: true }).fill('1');
  await page.getByRole('button', { name: 'Use / remove' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Used 1' })).toBeVisible();

  await page.getByRole('link', { name: 'Back to the pantry' }).click();
  await expect(cell(stockRow(page, 'Lentils'), 'Quantity')).toHaveText('4');

  // Undo it from the history of that same group.
  const again = await openEntries(stockRow(page, 'Lentils'));
  await again.getByRole('link', { name: /Best before Jun 2027/ }).click();
  await page.getByRole('button', { name: 'Undo' }).first().click();
  await expect(page.getByRole('status').filter({ hasText: 'Undone' })).toBeVisible();

  await page.getByRole('link', { name: 'Back to the pantry' }).click();
  await expect(cell(stockRow(page, 'Lentils'), 'Quantity')).toHaveText('5');
});

test('the stock survives a reload', async ({ page }) => {
  await addTwoLots(page, 'Black beans', BLACK_BEANS_BARCODE);
  await page.goto('/');
  await expect(cell(stockRow(page, 'Black beans'), 'Quantity')).toHaveText('5');

  await page.reload();

  const beans = stockRow(page, 'Black beans');
  await expect(cell(beans, 'Quantity')).toHaveText('5');
  const entries = await openEntries(beans);
  await expect(entries.getByRole('listitem')).toHaveCount(2);
});

test('the three tabs are there, Recipes says it is not built yet, and Publix BOGO offers an upload', async ({
  page,
}) => {
  await page.goto('/');

  const tabs = page.getByRole('navigation', { name: 'Pantry sections' });
  await expect(tabs.getByRole('link')).toHaveText(['Current stock', 'Recipes', 'Publix BOGO']);
  await expect(tabs.getByRole('link', { name: 'Current stock' })).toHaveAttribute(
    'aria-current',
    'page',
  );

  await tabs.getByRole('link', { name: 'Recipes' }).click();
  await expect(page).toHaveURL(/\/recipes$/);
  await expect(page.getByText('Recipes are not built yet.')).toBeVisible();
  await expect(tabs.getByRole('link', { name: 'Recipes' })).toHaveAttribute('aria-current', 'page');

  await tabs.getByRole('link', { name: 'Publix BOGO' }).click();
  await expect(page).toHaveURL(/\/bogo$/);
  // The e2e server runs with BOGO_READER=canned, so uploads are on. What the tab holds belongs to
  // bogo.spec.ts, which saves an ad on the same server; this test only looks for the button.
  await expect(page.getByRole('button', { name: 'Upload weekly ad' })).toBeVisible();
});

/**
 * A real one-finger swipe through Chrome's touch input (not events made up in the page), from
 * (`fromX`, `y`) to (`toX`, `y`) in a few steps.
 */
async function swipe(page: Page, fromX: number, toX: number, y: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const point = (x: number) => [{ x, y }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(fromX) });
  for (let i = 1; i <= 5; i++) {
    const x = fromX + ((toX - fromX) * i) / 5;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(x) });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

test('on a phone, a sideways swipe on or below the tab bar changes tab; above it does not', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'swiping is a touch gesture');
  await page.goto('/recipes');
  const tabs = page.getByRole('navigation', { name: 'Pantry sections' });
  const current = tabs.locator('[aria-current="page"]');
  await expect(current).toHaveText('Recipes');

  const width = page.viewportSize()!.width;
  const bar = (await tabs.boundingBox())!;
  const below = (await page.getByText('Recipes are not built yet.').boundingBox())!;
  const search = (await page.getByLabel('Search pantry').boundingBox())!;
  const refresh = (await page.getByRole('button', { name: 'Refresh' }).boundingBox())!;
  const left = width * 0.25;
  const right = width * 0.75;

  // Above the bar: the Refresh line, and the search box. Nothing changes.
  await swipe(page, right, left, refresh.y + refresh.height / 2);
  await swipe(page, right, left, search.y + search.height / 2);
  await expect(current).toHaveText('Recipes');

  // Left on the page under the bar: the next tab.
  await swipe(page, right, left, below.y + below.height / 2);
  await expect(page).toHaveURL(/\/bogo$/);
  await expect(current).toHaveText('Publix BOGO');

  // Left again on the last tab: it stays.
  await swipe(page, right, left, bar.y + bar.height / 2);
  await expect(current).toHaveText('Publix BOGO');

  // Right on the tab bar, twice: back to Current stock.
  await swipe(page, left, right, bar.y + bar.height / 2);
  await expect(current).toHaveText('Recipes');
  await swipe(page, left, right, bar.y + bar.height / 2);
  await expect(page).toHaveURL(/\/$/);
  await expect(current).toHaveText('Current stock');
});

test('choosing a place narrows the table and survives a visit to a stock page and Back to the pantry', async ({
  page,
}) => {
  await addProduct(page, 'Frozen peas', FROZEN_PEAS_BARCODE, 'Basement');
  await addProduct(page, 'Canned corn', CANNED_CORN_BARCODE, 'Kitchen Cupboard');
  await page.goto('/');
  await expect(stockRow(page, 'Frozen peas')).toBeVisible();
  await expect(stockRow(page, 'Canned corn')).toBeVisible();

  await choosePlace(page, 'Basement');

  await expect(stockRow(page, 'Frozen peas')).toBeVisible();
  await expect(stockRow(page, 'Canned corn')).toHaveCount(0);

  // The choice is kept for the browser tab, so a stock page and back does not lose it.
  await stockRow(page, 'Frozen peas').getByRole('link', { name: 'Frozen peas' }).click();
  await page.getByRole('link', { name: 'Back to the pantry' }).click();

  await expect(stockRow(page, 'Frozen peas')).toBeVisible();
  await expect(stockRow(page, 'Canned corn')).toHaveCount(0);
  await expectPlaceChosen(page, 'Basement');
});

test('a new product shows "Not sorted" when sorting is off', async ({ page }) => {
  await addProduct(page, 'Basmati rice', RICE_BARCODE, 'Kitchen Pantry');
  await page.goto('/');

  // The e2e servers run with PRODUCT_SORTING=off, so nobody is working on it either.
  await expect(cell(stockRow(page, 'Basmati rice'), 'Type')).toHaveText('Not sorted');
});

test('saving a type on the stock page shows it in the table', async ({ page }) => {
  await addProduct(page, 'Tomato soup', SOUP_BARCODE, 'Kitchen Pantry');
  await page.goto('/');
  await expect(cell(stockRow(page, 'Tomato soup'), 'Type')).toHaveText('Not sorted');

  await stockRow(page, 'Tomato soup').getByRole('link', { name: 'Tomato soup' }).click();
  await page.getByRole('combobox', { name: 'Type' }).selectOption({ label: 'New type…' });
  await page.getByRole('textbox', { name: 'New type' }).fill('Soups');
  await page.getByRole('button', { name: 'Save type' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Type saved' })).toBeVisible();

  await page.getByRole('link', { name: 'Back to the pantry' }).click();
  await expect(cell(stockRow(page, 'Tomato soup'), 'Type')).toHaveText('Soups');
});

test('sending the same add twice through the API raises the total once', async ({ request }) => {
  // Only the rows of this test's own product are summed. The pantry is shared with every other
  // test of the project (the BOGO spec adds groceries too), so a pantry-wide total would move
  // whenever another test happens to add something between the two reads.
  const totalOfOatMilk = async (): Promise<number> => {
    const response = await request.get('/api/pantry');
    expect(response.ok()).toBe(true);
    const pantry = (await response.json()) as {
      products: { product_id: string; name: string }[];
      stock: { product_id: string; package_count: number | null }[];
    };
    const oatMilk = new Set(
      pantry.products.filter((product) => product.name === 'Oat milk').map((p) => p.product_id),
    );
    return pantry.stock
      .filter((row) => oatMilk.has(row.product_id))
      .reduce((sum, row) => sum + (row.package_count ?? 0), 0);
  };
  const add = (operationId: string, name: string, quantity: number) => ({
    action: 'add',
    // The id is what makes the second send a repeat of the first, not a new purchase.
    operationId,
    mode: 'initial_count',
    product: { newProduct: { name } },
    quantity,
    location: 'Kitchen Pantry',
    dates: [],
    scans: [],
  });
  const body = add(randomUUID(), 'Oat milk', 4);
  const before = await totalOfOatMilk();

  const first = await request.post('/api/operations', { data: body });
  // Somebody else's groceries land between the two sends, as another spec's would. They are not
  // oat milk, so they must not enter this test's numbers.
  const other = await request.post('/api/operations', {
    data: add(randomUUID(), 'Other groceries added meanwhile', 3),
  });
  const second = await request.post('/api/operations', { data: body });

  expect(first.ok()).toBe(true);
  expect(other.ok()).toBe(true);
  expect(second.ok()).toBe(true);
  expect(((await first.json()) as { replayed: boolean }).replayed).toBe(false);
  expect(((await second.json()) as { replayed: boolean }).replayed).toBe(true);
  expect(await totalOfOatMilk()).toBe(before + 4);
});

test('a scan typed right after choosing a place reaches the barcode field, not the dropdown', async ({
  page,
}) => {
  await page.goto('/add');
  const location = page.getByLabel('Location', { exact: true });
  await location.selectOption('Kitchen Cupboard');
  await location.focus();

  // Keystrokes, the way a scanner sends them. It starts with letters that match options
  // ("B", "K"), so a dropdown that took the keys would jump to another place.
  await page.keyboard.type('BK-SHELF-7');
  await page.keyboard.press('Enter');

  await expect(page.getByLabel('Name', { exact: true })).toBeVisible();
  await expect(location).toHaveValue('Kitchen Cupboard');
  await expect(page.getByLabel('Scan or type a barcode')).toBeFocused();
});

test('the API refuses new stock in a place that is not one of the house places', async ({
  request,
}) => {
  const response = await request.post('/api/operations', {
    data: {
      action: 'add',
      operationId: randomUUID(),
      mode: 'initial_count',
      product: { newProduct: { name: 'Oat milk' } },
      quantity: 1,
      location: 'Garage',
      dates: [],
      scans: [],
    },
  });

  expect(response.status()).toBe(422);
  expect(((await response.json()) as { error: { code: string } }).error.code).toBe('unknown_place');
});

test('the app can be installed: a standalone manifest and a registered service worker', async ({
  page,
  request,
}) => {
  const response = await request.get('/manifest.webmanifest');
  expect(response.ok()).toBe(true);
  expect(await response.json()).toMatchObject({
    name: 'Pantry',
    short_name: 'Pantry',
    display: 'standalone',
    start_url: '/',
  });

  await page.goto('/');

  // `ready` waits for the worker to be installed and active.
  const worker = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return { scope: registration.scope, state: registration.active?.state ?? null };
  });
  expect(worker.scope).toBe(new URL('/', page.url()).href);
  expect(worker.state).not.toBeNull();
});

// The end-to-end servers use the development login (DEV_USER_EMAIL), so there is no Google sign-in.
test('shows who is signed in, with no sign-out under the development login', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByText('e2e@example.com')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
});

test('the sign-in page says sign-in is not set up under the development login', async ({
  page,
}) => {
  await page.goto('/signin');

  await expect(page.getByText('Sign-in is not set up on this server.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in with Google' })).toHaveCount(0);
});

test('the service worker leaves /auth/ to the server', async ({ request }) => {
  // The worker's file lists the addresses it must not answer from its cache; /auth/google has to
  // reach the server in an installed app.
  const response = await request.get('/sw.js');

  expect(response.ok()).toBe(true);
  expect(await response.text()).toContain(String.raw`^\/auth\/`);
});
