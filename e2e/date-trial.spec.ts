// The date reading trial screen, in a real browser against the built app (see playwright.config.ts).
//
// This is the one test that runs the REAL text reader (Tesseract, in a worker, from the app's own
// /ocr/ files). A test machine has no camera, so the page is given a fake one before it loads: a
// canvas stream that shows a label date, and nothing else is faked. The reading, the two reads in
// a row that must agree, the date rules and the screen are all the real code.

import { expect, test } from '@playwright/test';

// A year from now, so the date is always one the rules accept (they take about 2 years back and
// 10 ahead of today) however old this test gets.
const YEAR = new Date().getFullYear() + 1;
const LABEL = `BEST BY JUN ${YEAR}`;

test('the real reader reads a printed date off the camera picture, and calls only its own server', async ({
  page,
}) => {
  // The real reader on a build machine can be slow: it is allowed 60 s below, and a little more
  // for the page and the reader's files to load.
  test.setTimeout(100_000);

  // Every request the page makes, collected from before the first one. No picture and no text may
  // go anywhere but the app's own server.
  const urls: string[] = [];
  page.on('request', (request) => urls.push(request.url()));

  await page.addInitScript((label) => {
    // The reader reads the middle 80% by 25% of the picture (its "aiming box"). A plain, large,
    // black-on-white line of text, centred and as wide as that box allows, is the easiest thing it
    // can be given: the test is about the pieces working together, not about hard labels. A
    // modest 640x480 keeps the real reader quick.
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    const context = canvas.getContext('2d')!;
    const boxWidth = canvas.width * 0.8;

    function draw(): void {
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#000';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      // Size the text so its width is 90% of the aiming box, whatever font the machine has.
      context.font = 'bold 100px sans-serif';
      const size = (100 * boxWidth * 0.9) / context.measureText(label).width;
      context.font = `bold ${size}px sans-serif`;
      context.fillText(label, canvas.width / 2, canvas.height / 2);
    }
    // Redrawn all the time: a canvas stream only sends a frame when the canvas changes.
    draw();
    setInterval(() => {
      draw();
      // One almost invisible pixel that changes, so the stream really does send frames.
      context.fillStyle = `rgb(${Date.now() % 2 === 0 ? 254 : 255} 255 255)`;
      context.fillRect(0, 0, 1, 1);
    }, 100);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve(canvas.captureStream(15)) },
    });
  }, LABEL);

  await page.goto('/date-trial');
  await expect(page.getByRole('heading', { name: 'Date reading trial' })).toBeVisible();

  // The drawn box covers the part of the picture the reader reads: the middle 80% by 25% of the
  // 640x480 picture, scaled as `object-fit: cover` scales it to fit the video's place on the page.
  const video = page.locator('video.camera-video');
  const aim = page.getByTestId('aim-box');
  await expect(aim).toBeVisible();
  await expect
    .poll(async () => {
      const [view, box] = [await video.boundingBox(), await aim.boundingBox()];
      if (view === null || box === null) return null;
      const scale = Math.max(view.width / 640, view.height / 480);
      return [
        box.width - 512 * scale,
        box.height - 120 * scale,
        box.x + box.width / 2 - (view.x + view.width / 2),
        box.y + box.height / 2 - (view.y + view.height / 2),
      ].every((difference) => Math.abs(difference) <= 2);
    })
    .toBe(true);

  const accepted = page.getByRole('region', { name: 'Accepted reading' });
  await expect(accepted).toContainText(`Best before · Jun ${YEAR}`, { timeout: 60_000 });
  await expect(accepted.getByRole('button', { name: 'Read again' })).toBeVisible();

  const appOrigin = new URL(page.url()).origin;
  expect(urls.length).toBeGreaterThan(0);
  for (const url of urls) {
    // A blob: or data: address is made inside the page; it carries no request to anywhere else.
    if (url.startsWith('blob:') || url.startsWith('data:')) continue;
    expect(new URL(url).origin, `request to ${url}`).toBe(appOrigin);
  }
});
