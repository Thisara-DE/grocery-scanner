// End-to-end tests: a real browser against the real, built app.
//
// The two projects (a desktop browser and a Pixel 7 phone) each get their OWN server, port and
// data file. Both run the same tests with the same barcode, so on one shared pantry they would
// add to each other's totals. A server starts on a brand-new, empty data file in the system
// temp folder, so a run never touches the household's pantry (data/pantry.json).

import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// Playwright loads this file in the main process and again in every worker. Setting the folder
// in the environment the first time means they all see the same one.
const dataFolder = (process.env.PANTRY_E2E_DIR ??= path.join(
  os.tmpdir(),
  `pantry-e2e-${randomUUID()}`,
));

const DEV_USER = 'e2e@example.com';
const projects = [
  { name: 'desktop-chromium', port: 4173, device: devices['Desktop Chrome'] },
  { name: 'mobile-pixel-7', port: 4174, device: devices['Pixel 7'] },
];

export default defineConfig({
  testDir: 'e2e',
  // A test that fails once must show up as a failure: a retry would add its groceries a second
  // time and hide what went wrong.
  retries: 0,
  // One worker: a project's spec files (pantry, bogo) share that project's server and pantry, and
  // Playwright runs different files in parallel, one worker each. The two files would then write
  // to one pantry at the same moment. Each test also keeps to its own products, so this is a second
  // guard, not the only one. One worker also avoids a stall seen with more: with the default (4
  // here), first page loads of a fresh server stalled for 20 to 35 seconds in 2 of 3 local runs
  // (Windows, project in a Dropbox folder); with 2 workers 5 of 5 runs passed. Revisit if the run
  // gets too slow.
  workers: 1,
  reporter: [['list']],
  globalTeardown: './e2e/global-teardown.ts',

  projects: projects.map(({ name, port, device }) => ({
    name,
    use: { ...device, baseURL: `http://127.0.0.1:${port}` },
  })),

  // Playwright starts these one after the other and waits for each to answer, so the first one's
  // build is finished before the second starts and finds the same finished files.
  webServer: projects.map(({ name, port }, index) => ({
    // The build comes first, once: the server serves the files it finds in dist/web.
    command: index === 0 ? 'npm run build && npm start' : 'npm start',
    url: `http://127.0.0.1:${port}/api/health`,
    // Always a fresh server: reusing one could start a test on somebody's old data.
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      PORT: String(port),
      PANTRY_DATA_FILE: path.join(dataFolder, `${name}.json`),
      DEV_USER_EMAIL: DEV_USER,
      HOUSEHOLD_ALLOWLIST: DEV_USER,
      WEB_ROOT: 'dist/web',
      // Never ask Open Food Facts about a scan: the tests must not need the internet.
      PRODUCT_LOOKUP: 'off',
      // Tests must never call Claude: sorting is off and a key from somebody's .env is blanked.
      PRODUCT_SORTING: 'off',
      ANTHROPIC_API_KEY: '',
      // The BOGO tab is tested with a fixed reader that never calls Claude (development login only).
      BOGO_READER: 'canned',
      // `npm start` also reads the household's .env, but a setting that is already in the
      // environment wins over the file. These are set (blank means "not set") so nothing in
      // somebody's .env, such as a different HOST or demo mode, can change what the tests run on.
      HOST: '127.0.0.1',
      HOUSEHOLD_TIMEZONE: '',
      PANTRY_DEMO: '',
      ALLOW_DEV_LOGIN_ON_NETWORK: '',
    },
  })),
});
