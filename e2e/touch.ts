// Touch gestures for the phone project, shared by the spec files.

import type { Page } from '@playwright/test';

/**
 * A real one-finger swipe through Chrome's touch input (not events made up in the page), from
 * (`fromX`, `y`) to (`toX`, `y`) in a few steps.
 */
export async function swipe(page: Page, fromX: number, toX: number, y: number): Promise<void> {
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
