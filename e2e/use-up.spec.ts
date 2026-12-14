// Use up by camera, in a real browser against the built app (see playwright.config.ts).
//
// A test machine has no camera, so the page is given a fake one before it loads: a canvas stream
// for getUserMedia, and a BarcodeDetector that "sees" whatever code the test sets. Everything
// after the camera (the reader's acceptance rule, the card, the post, undo) is the real code.
//
// Like pantry.spec.ts, the test keeps to a product of its own (its own name and barcode), because
// every test of a project shares that project's pantry.

import { expect, test, type Page } from '@playwright/test';

// Real, valid UPC-A codes (the last digit is a correct check digit). The first is the product the
// test adds; the second is one no test ever adds.
const TOMATOES_BARCODE = '042100005264';
const UNKNOWN_BARCODE = '078742013138';

declare global {
  interface Window {
    /** What the fake reader sees in front of the camera; null for nothing. */
    __fakeCode: string | null;
  }
}

/** Installs the fake camera and reader. Must run before the page's own scripts. */
async function installFakeCamera(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__fakeCode = null;

    // A canvas that is redrawn all the time gives a stream with real frames, so `video.play()`
    // behaves as it does with a camera.
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    const context = canvas.getContext('2d')!;
    setInterval(() => {
      context.fillStyle = `hsl(${Date.now() % 360} 40% 50%)`;
      context.fillRect(0, 0, canvas.width, canvas.height);
    }, 50);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve(canvas.captureStream(20)) },
    });

    // The page uses the browser's own reader only when it reads all four formats, so this one says
    // it does (and the library, with its WebAssembly file, is never loaded).
    class FakeBarcodeDetector {
      static getSupportedFormats(): Promise<string[]> {
        return Promise.resolve(['upc_a', 'upc_e', 'ean_13', 'ean_8']);
      }
      detect(): Promise<{ rawValue: string; format: string }[]> {
        const code = window.__fakeCode;
        return Promise.resolve(code === null ? [] : [{ rawValue: code, format: 'upc_a' }]);
      }
    }
    Object.defineProperty(window, 'BarcodeDetector', {
      configurable: true,
      value: FakeBarcodeDetector,
    });
  });
}

/** Puts a package in front of the fake camera, or takes it away (null). */
async function showToCamera(page: Page, code: string | null): Promise<void> {
  await page.evaluate((value) => {
    window.__fakeCode = value;
  }, code);
}

/** Adds 2 of a new product on the add page, by typing its barcode, with a June 2027 date. */
async function addTwoTomatoes(page: Page): Promise<void> {
  await page.goto('/add');
  await page.getByLabel('Location', { exact: true }).selectOption('Kitchen Pantry');
  const field = page.getByLabel('Scan or type a barcode');
  await field.pressSequentially(TOMATOES_BARCODE);
  await field.press('Enter');
  // The e2e server has no catalog (PRODUCT_LOOKUP=off), so a new product is named by hand.
  await page.getByLabel('Name', { exact: true }).fill('Use up tomatoes');
  await page.getByLabel('Quantity', { exact: true }).fill('2');
  await page.getByRole('button', { name: 'Add a date' }).click();
  const date = page.getByRole('group', { name: 'Date 1' });
  await date.getByLabel('Precision').selectOption('month');
  await date.getByRole('textbox', { name: 'Year' }).fill('2027');
  await date.getByRole('textbox', { name: 'Month' }).fill('6');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('Saved: 2 x Use up tomatoes, Best before Jun 2027')).toBeVisible();
}

test('the camera takes one package, undo puts it back, and an unknown code changes nothing', async ({
  page,
}) => {
  await installFakeCamera(page);
  await addTwoTomatoes(page);

  await page.goto('/use');
  await expect(page.getByText('Ready for the next barcode.')).toBeVisible();

  // The reader counts a code only after it has seen it in several frames in a row.
  await showToCamera(page, TOMATOES_BARCODE);
  await expect(page.getByText('Took 1: Use up tomatoes')).toBeVisible();
  await expect(page.getByText('1 left · best before Jun 2027 · Kitchen Pantry')).toBeVisible();

  // The person moves the package away, as they would after the read. The reader reports a code
  // once and holds it until the view has been empty for a moment, so this is the realistic end.
  await showToCamera(page, null);

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText('Undone', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Back to the pantry' }).click();
  const row = page
    .getByRole('table', { name: 'Current stock' })
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: 'Use up tomatoes', exact: true }) });
  await expect(row.locator('td[data-label="Quantity"]')).toHaveText('2');

  // A fresh page, so the fake camera starts empty again; a product code the pantry never saw.
  await page.goto('/use');
  await expect(page.getByText('Ready for the next barcode.')).toBeVisible();
  await showToCamera(page, UNKNOWN_BARCODE);
  await expect(
    page.getByText(`Not in the pantry: ${UNKNOWN_BARCODE}. Nothing was changed.`),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add it instead' })).toBeVisible();
});
