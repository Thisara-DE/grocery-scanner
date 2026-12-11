// The development server's dependency cache must live outside the project folder. The project sits
// in a Dropbox folder, and Dropbox holds a freshly written folder open while it syncs it, so Vite's
// rename of its new cache into place fails with EBUSY every time. The page then asks for cached
// files that were never committed and stays blank (504 "Outdated Optimize Dep").

import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import config from '../vite.config';

const projectRoot = path.resolve(import.meta.dirname, '..');

describe('vite.config.ts', () => {
  it('keeps the dependency cache outside the project folder, in the system temp folder', () => {
    const cacheDir = config.cacheDir;
    expect(cacheDir).toBeTypeOf('string');
    const fromProject = path.relative(projectRoot, path.resolve(cacheDir as string));
    expect(fromProject.startsWith('..') || path.isAbsolute(fromProject)).toBe(true);
    expect(path.resolve(cacheDir as string).startsWith(path.resolve(os.tmpdir()))).toBe(true);
  });

  it('gives each checkout its own cache, so two copies of the project never share one', () => {
    expect(path.basename(config.cacheDir as string)).toMatch(/^grocery-scanner-vite-[0-9a-f]{8}$/);
  });
});
