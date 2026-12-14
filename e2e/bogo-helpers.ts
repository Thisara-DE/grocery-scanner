// Shared by the BOGO specs: the canned two-page ad and the steps to choose it.

import { Buffer } from 'node:buffer';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';

export const TWO_PAGE_PDF = fileURLToPath(new URL('./fixtures/two-page-ad.pdf', import.meta.url));

/** Picks files in the (hidden) file input, the way the Upload weekly ad button would. */
export async function chooseFiles(
  page: Page,
  files: string | { name: string; mimeType: string; buffer: Buffer }[],
): Promise<void> {
  await page.getByLabel('Weekly ad files').setInputFiles(files);
}

/** The page's summary after a reading: the three items of the canned ad. */
export async function expectSummaryOfThreeItems(page: Page): Promise<void> {
  // Reading goes through the real PDF drawing or image encoding, so it gets a generous wait.
  await expect(page.getByRole('heading', { name: 'Found 3 BOGO items' })).toBeVisible({
    timeout: 30_000,
  });
}
