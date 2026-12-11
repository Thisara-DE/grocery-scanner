import { mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newAd, type BogoAd } from '../domain/bogo';
import { BogoFileStore, bogoFilePath, MemoryBogoStore } from './bogo-store';

let folder: string;
let file: string;
let lines: string[];
const log = (line: string) => lines.push(line);

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'pantry-bogo-store-'));
  file = path.join(folder, 'pantry.bogo.json');
  lines = [];
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

/** A two-item ad with one item marked and matched, so every field has a non-empty value somewhere. */
function anAd(): BogoAd {
  let next = 0;
  const base = newAd(
    [
      { name: 'Publix Hummus', details: '8 oz', savings: 'Save $4', group: 'Deli', page: 1 },
      { name: 'Baguette', details: '', savings: '', group: 'Bakery', page: 2 },
    ],
    { storeName: 'Coweta Crossroads', validFrom: '2026-12-09', validTo: '2026-12-15' },
    { adId: 'ad_1', newItemId: () => `itm_${++next}` },
    '2026-12-09T10:00:00.000Z',
  );
  const [first, second] = base.items;
  return {
    ...base,
    items: [
      {
        ...first!,
        sameProductIds: ['p1'],
        similarProductIds: ['p2'],
        toBuyAt: '2026-12-10T08:00:00.000Z',
        bought: true,
      },
      second!,
    ],
    matchedAt: '2026-12-10T09:00:00.000Z',
    matchSeenProductIds: ['p1', 'p2'],
  };
}

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

describe('BogoFileStore.load', () => {
  it('no file is no ad', async () => {
    expect(await new BogoFileStore(file, log).load()).toBeNull();
    expect(lines).toEqual([]);
  });

  it('save then load gives the same ad', async () => {
    const ad = anAd();
    await new BogoFileStore(file, log).save(ad);

    // A new store, as after a restart.
    expect(await new BogoFileStore(file, log).load()).toEqual(ad);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, ad });
    expect(await readdir(folder)).toEqual(['pantry.bogo.json']);
  });

  it('saves "no ad" as an ad of null that loads back as no ad', async () => {
    const store = new BogoFileStore(file, log);
    await store.save(anAd());
    await store.save(null);

    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, ad: null });
    expect(await store.load()).toBeNull();
  });

  it('a damaged file is set aside under a new name, logged, and loads as no ad', async () => {
    const bytes = '{"version":1,"ad":{"id":"SECRET-ad-text';
    await writeFile(file, bytes, 'utf8');

    expect(await new BogoFileStore(file, log).load()).toBeNull();

    const names = await readdir(folder);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^pantry\.bogo\.json\.unreadable-\d+$/);
    expect(await readFile(path.join(folder, names[0] as string), 'utf8')).toBe(bytes);
    // One line that names the file and the kind of problem, never the file's content.
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('pantry.bogo.json');
    expect(lines[0]).not.toContain('SECRET');
  });

  it('a file with a surprise field is set aside too', async () => {
    const withExtra = { version: 1, ad: { ...anAd(), surprise: 'SECRET-extra' } };
    await writeFile(file, JSON.stringify(withExtra), 'utf8');

    expect(await new BogoFileStore(file, log).load()).toBeNull();

    expect(await readdir(folder)).toEqual([expect.stringMatching(/\.unreadable-\d+$/)]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('SECRET');
  });

  it.each([
    ['an unknown version', (ad: BogoAd) => ({ version: 2, ad })],
    [
      'a surprise field on an item',
      (ad: BogoAd) => ({ version: 1, ad: { ...ad, items: [{ ...ad.items[0], x: 1 }] } }),
    ],
    ['a missing field', (ad: BogoAd) => ({ version: 1, ad: { ...ad, matchedAt: undefined } })],
    ['a wrong type', (ad: BogoAd) => ({ version: 1, ad: { ...ad, matchGaveUp: 'no' } })],
    ['a top-level surprise field', (ad: BogoAd) => ({ version: 1, ad, extra: true })],
  ])('sets a file with %s aside', async (_label, build) => {
    await writeFile(file, JSON.stringify(build(anAd())), 'utf8');

    expect(await new BogoFileStore(file, log).load()).toBeNull();

    expect(await readdir(folder)).toEqual([expect.stringMatching(/\.unreadable-\d+$/)]);
  });

  it('lets other read errors through, so the service can log them once', async () => {
    // Reading a folder as a file fails with EISDIR, which is not a damaged file.
    const error = await new BogoFileStore(folder, log).load().catch((caught: unknown) => caught);

    expect((error as NodeJS.ErrnoException).code).toBe('EISDIR');
    expect(await readdir(folder)).toEqual([]);
  });
});

describe('BogoFileStore.save', () => {
  it('creates the parent folder when it is missing', async () => {
    const nested = path.join(folder, 'data', 'pantry.bogo.json');
    await new BogoFileStore(nested, log).save(anAd());

    expect(await new BogoFileStore(nested, log).load()).toEqual(anAd());
  });

  it('retries a rename that another program holds up, then succeeds', async () => {
    const pauses: number[] = [];
    let calls = 0;
    const store = new BogoFileStore(file, log, {
      rename: async (from, to) => {
        calls += 1;
        if (calls <= 2) throw errno('EBUSY');
        await rename(from, to);
      },
      sleep: async (ms) => {
        pauses.push(ms);
      },
    });

    await store.save(anAd());

    expect(calls).toBe(3);
    expect(pauses).toEqual([50, 100]);
    expect(await store.load()).toEqual(anAd());
    expect(await readdir(folder)).toEqual(['pantry.bogo.json']);
  });

  it('a failed rename leaves the old file and no temp file', async () => {
    const store = new BogoFileStore(file, log);
    await store.save(anAd());
    const before = await readFile(file, 'utf8');

    const failing = new BogoFileStore(file, log, {
      rename: async () => {
        throw errno('EPERM');
      },
      sleep: async () => {},
    });
    const other: BogoAd = { ...anAd(), id: 'ad_2' };

    await expect(failing.save(other)).rejects.toMatchObject({ code: 'EPERM' });

    expect(await readFile(file, 'utf8')).toBe(before);
    expect(await readdir(folder)).toEqual(['pantry.bogo.json']);
  });

  it('a failed write throws the original error and removes the temp file', async () => {
    const store = new BogoFileStore(file, log, {
      writeTemp: async (tempPath, text) => {
        await writeFile(tempPath, text.slice(0, 10), 'utf8');
        throw errno('ENOSPC');
      },
    });

    await expect(store.save(anAd())).rejects.toMatchObject({ code: 'ENOSPC' });

    expect(await readdir(folder)).toEqual([]);
  });
});

describe('MemoryBogoStore', () => {
  it('keeps a copy, so changing the ad afterwards changes nothing stored', async () => {
    const store = new MemoryBogoStore();
    expect(await store.load()).toBeNull();

    const ad = anAd();
    await store.save(ad);
    ad.storeName = 'Changed';

    expect((await store.load())?.storeName).toBe('Coweta Crossroads');
  });
});

describe('bogoFilePath', () => {
  it.each([
    ['data/pantry.json', 'data/pantry.bogo.json'],
    ['data/demo.json', 'data/demo.bogo.json'],
    ['data/pantry', 'data/pantry.bogo.json'],
  ])('%s gives %s', (dataFile, expected) => {
    expect(bogoFilePath(dataFile)).toBe(expected);
  });
});
