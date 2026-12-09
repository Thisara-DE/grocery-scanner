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
  await page.getByLabel('Location', { exact: true }).fill('Pantry');
  await addLot(page, name, barcode, { quantity: 2, ...JUNE_2027 }, false);
  await addLot(page, name, barcode, { quantity: 3, ...MARCH_2028 }, true);
}

/** The pantry page's block for one product. */
function productBlock(page: Page, name: string): Locator {
  return page.getByRole('region', { name, exact: true });
}

test('adding two lots of one scanned product shows one product with two rows and 5 in stock', async ({
  page,
}) => {
  await addTwoLots(page, 'Chickpeas', CHICKPEAS_BARCODE);

  await page.getByRole('link', { name: 'Back to the pantry' }).click();

  await expect(page.getByRole('heading', { level: 2, name: 'Chickpeas', exact: true })).toHaveCount(
    1,
  );
  const chickpeas = productBlock(page, 'Chickpeas');
  await expect(chickpeas.getByText('5 in stock')).toBeVisible();
  await expect(chickpeas.getByRole('listitem')).toHaveCount(2);
  await expect(chickpeas.getByText('Best before Jun 2027')).toBeVisible();
  await expect(chickpeas.getByText('Best before Mar 2028')).toBeVisible();
});

test('using one from the June group leaves 4 in total, and undo brings it back to 5', async ({
  page,
}) => {
  await addTwoLots(page, 'Lentils', LENTILS_BARCODE);
  await page.goto('/');
  const lentils = productBlock(page, 'Lentils');
  await expect(lentils.getByText('5 in stock')).toBeVisible();

  // Use one from the June 2027 group.
  await lentils.getByRole('link', { name: /Best before Jun 2027/ }).click();
  await page.getByLabel('Quantity', { exact: true }).fill('1');
  await page.getByRole('button', { name: 'Use / remove' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Used 1' })).toBeVisible();

  await page.getByRole('link', { name: 'Back to the pantry' }).click();
  await expect(lentils.getByText('4 in stock')).toBeVisible();

  // Undo it from the history of that same group.
  await lentils.getByRole('link', { name: /Best before Jun 2027/ }).click();
  await page.getByRole('button', { name: 'Undo' }).first().click();
  await expect(page.getByRole('status').filter({ hasText: 'Undone' })).toBeVisible();

  await page.getByRole('link', { name: 'Back to the pantry' }).click();
  await expect(lentils.getByText('5 in stock')).toBeVisible();
});

test('the stock survives a reload', async ({ page }) => {
  await addTwoLots(page, 'Black beans', BLACK_BEANS_BARCODE);
  await page.goto('/');
  await expect(productBlock(page, 'Black beans').getByText('5 in stock')).toBeVisible();

  await page.reload();

  const beans = productBlock(page, 'Black beans');
  await expect(beans.getByText('5 in stock')).toBeVisible();
  await expect(beans.getByRole('listitem')).toHaveCount(2);
});

test('sending the same add twice through the API raises the total once', async ({ request }) => {
  const totalInStock = async (): Promise<number> => {
    const response = await request.get('/api/pantry');
    expect(response.ok()).toBe(true);
    const pantry = (await response.json()) as { stock: { package_count: number | null }[] };
    return pantry.stock.reduce((sum, row) => sum + (row.package_count ?? 0), 0);
  };
  const body = {
    action: 'add',
    // The id is what makes the second send a repeat of the first, not a new purchase.
    operationId: randomUUID(),
    mode: 'initial_count',
    product: { newProduct: { name: 'Oat milk' } },
    quantity: 4,
    location: 'Pantry',
    dates: [],
    scans: [],
  };
  const before = await totalInStock();

  const first = await request.post('/api/operations', { data: body });
  const second = await request.post('/api/operations', { data: body });

  expect(first.ok()).toBe(true);
  expect(second.ok()).toBe(true);
  expect(((await first.json()) as { replayed: boolean }).replayed).toBe(false);
  expect(((await second.json()) as { replayed: boolean }).replayed).toBe(true);
  expect(await totalInStock()).toBe(before + 4);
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
