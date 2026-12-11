// The Publix BOGO tab in a real browser: upload an ad, see its stock, use the To buy list.
//
// The e2e servers read ads with the canned reader (BOGO_READER=canned in playwright.config.ts), so
// no Claude is called: page 1 gives Garden Hummus and Harbor Potato Chips, page 2 gives Garden
// Hummus again and Mill Road Spaghetti, whatever the picture shows. The real part is the browser:
// pdf.js draws the PDF's pages on canvases, and images are decoded and re-encoded as JPEG.
//
// Each project has one server and so one ad, and these tests share it: they run in order, and
// each starts from what the one before left (a test says so where it depends on that).

import { Buffer } from 'node:buffer';
import { crc32, deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { swipe } from './touch';

const TWO_PAGE_PDF = fileURLToPath(new URL('./fixtures/two-page-ad.pdf', import.meta.url));
// A real, valid barcode (see pantry.spec.ts), used by no other test.
const HUMMUS_BARCODE = '9780306406157';

/** One PNG chunk: length, type, data, then a checksum of type + data. */
function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

/** A small, valid, all-white PNG, built from bytes so no image file has to be kept. */
function whitePng(size = 16): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); // width
  header.writeUInt32BE(size, 4); // height
  header[8] = 8; // 8 bits per channel
  header[9] = 2; // colour type 2: RGB
  // Every row is a filter byte (0: none) and then 3 bytes a pixel, all 255.
  const rows = Buffer.alloc(size * (1 + size * 3), 255);
  for (let y = 0; y < size; y += 1) rows[y * (1 + size * 3)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Picks files in the (hidden) file input, the way the Upload weekly ad button would. */
async function chooseFiles(
  page: Page,
  files: string | { name: string; mimeType: string; buffer: Buffer }[],
): Promise<void> {
  await page.getByLabel('Weekly ad files').setInputFiles(files);
}

/** The page's summary after a reading: the three items of the canned ad. */
async function expectSummaryOfThreeItems(page: Page): Promise<void> {
  // Reading goes through the real PDF drawing or image encoding, so it gets a generous wait.
  await expect(page.getByRole('heading', { name: 'Found 3 BOGO items' })).toBeVisible({
    timeout: 30_000,
  });
}

/** Adds a product of 2 on the add page, with no date, the way a household would. */
async function addGardenHummus(page: Page): Promise<void> {
  await page.goto('/add');
  await page.getByLabel('Location', { exact: true }).selectOption('Kitchen Cupboard');
  await page.getByLabel('Scan or type a barcode').pressSequentially(HUMMUS_BARCODE);
  await page.getByLabel('Scan or type a barcode').press('Enter');
  await page.getByLabel('Name', { exact: true }).fill('Garden Hummus');
  await page.getByLabel('Quantity', { exact: true }).fill('2');
  await page.getByLabel('No readable date').check();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('Saved: 2 x Garden Hummus, no date recorded')).toBeVisible();
}

test.describe.serial('the Publix BOGO tab', () => {
  test('uploading the two-page PDF shows the summary with Dec 9 to Dec 15 and Test Market, and Save lists three items in three groups', async ({
    page,
  }) => {
    await page.goto('/bogo');
    // No ad is saved yet on a fresh server.
    await expect(page.getByText('No weekly ad yet.')).toBeVisible();

    await chooseFiles(page, TWO_PAGE_PDF);
    await expectSummaryOfThreeItems(page);
    // Garden Hummus is on both pages and is kept once.
    await expect(page.getByLabel('Store')).toHaveValue('Test Market');
    await expect(page.getByLabel('Sale starts')).toHaveValue('2026-12-09');
    await expect(page.getByLabel('Sale ends')).toHaveValue('2026-12-15');

    await page.getByRole('button', { name: 'Save' }).click();

    await expect(page.getByText('Dec 9 – Dec 15 · Test Market')).toBeVisible();
    await expect(page.getByText('Deli (1)')).toBeVisible();
    await expect(page.getByText('Snacks (1)')).toBeVisible();
    await expect(page.getByText('Pasta and grains (1)')).toBeVisible();
    // Groups start folded; she opens each to see its items.
    await expect(page.getByText('Harbor Potato Chips')).toBeHidden();
    for (const group of ['Deli (1)', 'Snacks (1)', 'Pasta and grains (1)']) {
      await page.getByText(group).click();
    }
    await expect(page.getByText('Garden Hummus', { exact: true })).toHaveCount(1);
    await expect(page.getByText('Harbor Potato Chips')).toBeVisible();
    await expect(page.getByText('Mill Road Spaghetti')).toBeVisible();
  });

  test("after adding a product named Garden Hummus with 2 in stock, its row shows Have 2 and the product's name", async ({
    page,
  }) => {
    // The matcher looks at a pantry change half a minute later, but it always looks when an ad is
    // saved. So the product goes in first and the ad is saved again (nothing is marked To buy yet,
    // so nothing asks before replacing it).
    await addGardenHummus(page);
    await page.goto('/bogo');
    await chooseFiles(page, TWO_PAGE_PDF);
    await expectSummaryOfThreeItems(page);
    await page.getByRole('button', { name: 'Save' }).click();

    // The tab reloads itself while the stock is being checked; no Refresh is pressed.
    await page.getByText('Deli (1)').click();
    const hummus = page.getByRole('listitem').filter({ hasText: 'Garden Hummus' });
    await expect(hummus.getByText('Have 2')).toBeVisible({ timeout: 20_000 });
    await expect(hummus.getByText('2 Garden Hummus')).toBeVisible();
  });

  test('marking Harbor Potato Chips puts it in To buy (1); ticking strikes it; both survive a reload', async ({
    page,
  }) => {
    await page.goto('/bogo');
    await page.getByText('Snacks (1)').click();
    const row = page.getByRole('listitem').filter({ hasText: 'Harbor Potato Chips' });
    await row.getByRole('button', { name: 'To buy' }).click();

    const toBuy = page.getByRole('region', { name: 'To buy (1)' });
    await expect(toBuy).toBeVisible();
    const box = toBuy.getByRole('checkbox', { name: 'Harbor Potato Chips, 8 oz' });
    await expect(box).not.toBeChecked();
    await expect(toBuy.getByText('Harbor Potato Chips')).not.toHaveCSS(
      'text-decoration-line',
      'line-through',
    );

    // click, not check(): the box changes once the server has answered, and check() looks at once.
    await box.click();
    await expect(box).toBeChecked();
    await expect(toBuy.getByText('Harbor Potato Chips')).toHaveCSS(
      'text-decoration-line',
      'line-through',
    );

    // Both the mark and the tick are saved on the server, not just on the page.
    await page.reload();
    const again = page.getByRole('region', { name: 'To buy (1)' });
    await expect(again.getByRole('checkbox', { name: 'Harbor Potato Chips, 8 oz' })).toBeChecked();
    await expect(again.getByText('Harbor Potato Chips')).toHaveCSS(
      'text-decoration-line',
      'line-through',
    );

    // Un-ticked again, so the next test starts with an item that is not bought yet.
    await again.getByRole('checkbox', { name: 'Harbor Potato Chips, 8 oz' }).click();
    await expect(
      again.getByRole('checkbox', { name: 'Harbor Potato Chips, 8 oz' }),
    ).not.toBeChecked();
    await expect(again.getByText('Harbor Potato Chips')).not.toHaveCSS(
      'text-decoration-line',
      'line-through',
    );
  });

  test('uploading again asks before replacing while an item is not bought; Keep the current ad keeps it', async ({
    page,
  }) => {
    await page.goto('/bogo');
    await expect(page.getByRole('region', { name: 'To buy (1)' })).toBeVisible();

    await chooseFiles(page, TWO_PAGE_PDF);

    await expect(page.getByRole('heading', { name: 'Replace the current ad?' })).toBeVisible();
    await expect(
      page.getByText('This replaces the current ad and its To buy list. 1 item is not bought yet.'),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Keep the current ad' }).click();

    await expect(page.getByRole('button', { name: 'Upload weekly ad' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'To buy (1)' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('region', { name: 'To buy (1)' })).toBeVisible();
  });

  test('two images upload the same way', async ({ page }) => {
    await page.goto('/bogo');
    await chooseFiles(page, [
      { name: 'page-1.png', mimeType: 'image/png', buffer: whitePng() },
      { name: 'page-2.png', mimeType: 'image/png', buffer: whitePng() },
    ]);

    // The ad still has an item to buy, so she is asked, and says yes this time.
    await page.getByRole('button', { name: 'Replace', exact: true }).click();
    await expectSummaryOfThreeItems(page);
    await expect(page.getByLabel('Store')).toHaveValue('Test Market');
    await expect(page.getByLabel('Sale starts')).toHaveValue('2026-12-09');
    await page.getByRole('button', { name: 'Save' }).click();

    await expect(page.getByText('Dec 9 – Dec 15 · Test Market')).toBeVisible();
    await expect(page.getByText('Deli (1)')).toBeVisible();
    await expect(page.getByText('Snacks (1)')).toBeVisible();
    await expect(page.getByText('Pasta and grains (1)')).toBeVisible();
    // The new ad starts with no To buy list.
    await expect(page.getByRole('region', { name: /^To buy/ })).toHaveCount(0);
  });

  test('GET /sw.js does not mention the PDF reader, and the tab still opens a PDF', async ({
    page,
    request,
  }) => {
    // The service worker precaches the app's files so it opens offline. The PDF reader is large
    // and only wanted when someone uploads a PDF, so it must not be in that list.
    const response = await request.get('/sw.js');
    expect(response.ok()).toBe(true);
    const worker = await response.text();
    expect(worker).toContain('index.html');
    expect(worker).not.toContain('pdfReader');
    expect(worker).not.toContain('pdf.worker');

    // Let the worker take over the page, so the PDF reader is loaded the way an installed app does.
    await page.goto('/bogo');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();

    await chooseFiles(page, TWO_PAGE_PDF);
    await expectSummaryOfThreeItems(page);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('button', { name: 'Upload weekly ad' })).toBeVisible();
  });

  test('on a phone, a sideways swipe does not leave the tab while an upload is open (F31)', async ({
    page,
    isMobile,
  }) => {
    test.skip(!isMobile, 'swiping is a touch gesture');
    // The test before ended with no To buy marks, so this upload goes straight to the summary.
    await page.goto('/bogo');
    await chooseFiles(page, TWO_PAGE_PDF);
    await expectSummaryOfThreeItems(page);

    const width = page.viewportSize()!.width;
    const heading = (await page
      .getByRole('heading', { name: 'Found 3 BOGO items' })
      .boundingBox())!;
    const bar = (await page.getByRole('navigation', { name: 'Pantry sections' }).boundingBox())!;
    // Right, on the panel and on the tab bar: either would go to Recipes and drop the reading.
    await swipe(page, width * 0.25, width * 0.75, heading.y + heading.height / 2);
    await swipe(page, width * 0.25, width * 0.75, bar.y + bar.height / 2);

    await expect(page).toHaveURL(/\/bogo$/);
    await expect(page.getByRole('heading', { name: 'Found 3 BOGO items' })).toBeVisible();
    await expect(page.getByLabel('Store')).toHaveValue('Test Market');

    // Once the upload is closed, the swipe works again.
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('button', { name: 'Upload weekly ad' })).toBeVisible();
    await swipe(page, width * 0.25, width * 0.75, bar.y + bar.height / 2);
    await expect(page).toHaveURL(/\/recipes$/);
  });
});
