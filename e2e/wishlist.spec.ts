// The wishlist on the Publix BOGO tab in a real browser: add a wish, see it matched against the
// ad, mark its deal To buy from there, and take the wishes off again.
//
// The server checks wishes with the canned checker (BOGO_READER=canned): a wish matches the items
// whose name has every word of it, so "hummus" finds Garden Hummus and "butter" finds nothing.
// Each project has one server and one wishlist, shared with every other spec: this test leaves no
// wish behind, even when it fails halfway (see afterEach).

import { expect, test, type Page } from '@playwright/test';
import { chooseFiles, expectSummaryOfThreeItems, TWO_PAGE_PDF } from './bogo-helpers';

/** The pantry's own day (the server's clock), which decides whether an ad is current. */
async function serverToday(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const response = await fetch('/api/pantry');
    return ((await response.json()) as { today: string }).today;
  });
}

/** 'YYYY-MM-DD' plus some days, as plain calendar arithmetic. */
function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Uploads the canned ad and saves it for the week that includes the server's today: the canned
 * dates (Dec 9 to 15, 2026) will be in the past one day, and a wish is only checked against an
 * ad that has not ended.
 */
async function saveAdForThisWeek(page: Page): Promise<void> {
  const today = await serverToday(page);
  await chooseFiles(page, TWO_PAGE_PDF);
  // An ad from an earlier spec with To buy marks would be asked about first; say yes.
  const replace = page.getByRole('button', { name: 'Replace', exact: true });
  const summary = page.getByRole('heading', { name: 'Found 3 BOGO items' });
  await expect(replace.or(summary)).toBeVisible({ timeout: 30_000 });
  if (await replace.isVisible()) await replace.click();
  await expectSummaryOfThreeItems(page);
  await page.getByLabel('Sale starts').fill(today);
  await page.getByLabel('Sale ends').fill(addDays(today, 6));
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Deli (1)')).toBeVisible();
}

test.afterEach(async ({ page }) => {
  // Whatever the test did or did not get to, no wish may stay: the next spec shares the server.
  await page.goto('/bogo');
  await page.evaluate(async () => {
    const list = (await (await fetch('/api/wishlist')).json()) as {
      wishlist: { wishes: Array<{ id: string }> };
    };
    for (const wish of list.wishlist.wishes) {
      await fetch(`/api/wishlist/wishes/${wish.id}/remove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
    }
  });
});

test('a wish is matched against the ad, its deal can be marked To buy there, and wishes come off again', async ({
  page,
}) => {
  page.on('dialog', (dialog) => void dialog.accept());
  await page.goto('/bogo');
  await saveAdForThisWeek(page);

  const wishlist = page.getByRole('region', { name: 'Wishlist' });
  await expect(wishlist.getByText('Items you are waiting to see on BOGO.')).toBeVisible();

  // A wish the ad has a deal for, found in the background: no Refresh is pressed.
  await wishlist.getByLabel('Add an item').fill('hummus');
  await wishlist.getByRole('button', { name: 'Add' }).click();
  await expect(wishlist.getByRole('heading', { name: 'On BOGO this week (1)' })).toBeVisible({
    timeout: 15_000,
  });
  // The wish's own row holds its deals, so the deal is the innermost row with the name (the last).
  const deal = wishlist.getByRole('listitem').filter({ hasText: 'Garden Hummus' }).last();
  await expect(deal.getByRole('button', { name: 'Remove' })).toHaveCount(0);

  // The same mark as in the groups: the item shows up in the To buy list.
  await deal.getByRole('button', { name: 'To buy' }).click();
  const toBuy = page.getByRole('region', { name: 'To buy (1)' });
  await expect(toBuy.getByText('Garden Hummus')).toBeVisible();
  await expect(deal.getByRole('button', { name: 'To buy' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // A wish with no deal waits in its own fold, which starts closed while something is matched.
  await wishlist.getByLabel('Add an item').fill('butter');
  await wishlist.getByRole('button', { name: 'Add' }).click();
  const waiting = wishlist.getByText('Still waiting (1)');
  await expect(waiting).toBeVisible();
  await waiting.click();
  await expect(wishlist.getByText('butter', { exact: true })).toBeVisible();

  // Both wishes are on the server, not just on the page.
  await page.reload();
  await expect(wishlist.getByRole('heading', { name: 'On BOGO this week (1)' })).toBeVisible();
  await wishlist.getByText('Still waiting (1)').click();
  await expect(wishlist.getByText('butter', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'To buy (1)' })).toBeVisible();

  // Un-mark the deal so the ad is left as it was found, then take both wishes off.
  await wishlist
    .getByRole('listitem')
    .filter({ hasText: 'Garden Hummus' })
    .last()
    .getByRole('button', { name: 'To buy' })
    .click();
  await expect(page.getByRole('region', { name: /^To buy/ })).toHaveCount(0);
  await wishlist.locator('details').getByRole('button', { name: 'Remove' }).click();
  await expect(wishlist.getByText('Still waiting')).toHaveCount(0);
  await wishlist.getByRole('button', { name: 'Remove' }).click();
  await expect(
    wishlist.getByText('Items you are waiting to see on BOGO. Each weekly ad is checked for them.'),
  ).toBeVisible();
});
