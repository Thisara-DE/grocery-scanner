// Runs once after all the tests: deletes the temporary pantry files this run created.

import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export default async function globalTeardown(): Promise<void> {
  const folder = process.env.PANTRY_E2E_DIR;
  if (folder === undefined) return;
  // Only ever delete what playwright.config.ts made: a folder named pantry-e2e-... in the temp folder.
  const isOurs =
    path.dirname(path.resolve(folder)) === path.resolve(os.tmpdir()) &&
    path.basename(folder).startsWith('pantry-e2e-');
  if (isOurs) await rm(folder, { recursive: true, force: true });
}
