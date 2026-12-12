import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EMPTY_WISHLIST, type Wishlist } from '../domain/wishlist';
import {
  MemoryWishlistStore,
  WishlistFileStore,
  WishlistUnreadableError,
  wishlistFilePath,
} from './wishlist-store';

let folder: string;
let file: string;
let lines: string[];
const log = (line: string) => lines.push(line);

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'pantry-wishlist-store-'));
  file = path.join(folder, 'pantry.wishlist.json');
  lines = [];
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

/** Two wishes, one answered, with every field non-empty somewhere. */
function aList(): Wishlist {
  return {
    wishes: [
      {
        id: 'w1',
        text: 'Hummus',
        addedAt: '2026-12-09T10:00:00.000Z',
        answer: {
          adId: 'ad_1',
          itemIds: ['itm_1', 'itm_2'],
          checkedAt: '2026-12-10T09:00:00.000Z',
        },
      },
      { id: 'w2', text: 'Baguette', addedAt: '2026-12-09T10:05:00.000Z', answer: null },
    ],
    startedAgainAt: '2026-12-08T08:00:00.000Z',
    gaveUpAdId: 'ad_0',
  };
}

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

describe('wishlistFilePath', () => {
  it.each([
    ['data/pantry.json', 'data/pantry.wishlist.json'],
    ['x.JSON', 'x.wishlist.json'],
    ['data/pantry', 'data/pantry.wishlist.json'],
  ])('%s gives %s', (dataFile, expected) => {
    expect(wishlistFilePath(dataFile)).toBe(expected);
  });
});

describe('WishlistFileStore.load', () => {
  it('no file loads as empty and startedAgain false', async () => {
    expect(await new WishlistFileStore(file, log).load()).toEqual({
      list: EMPTY_WISHLIST,
      startedAgain: false,
    });
    expect(lines).toEqual([]);
    expect(await readdir(folder)).toEqual([]);
  });

  it('round trip keeps wishes, answers, startedAgainAt and gaveUpAdId', async () => {
    const list = aList();
    await new WishlistFileStore(file, log).save(list);

    // A new store, as after a restart.
    expect(await new WishlistFileStore(file, log).load()).toEqual({ list, startedAgain: false });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ version: 1, ...list });
    expect(await readdir(folder)).toEqual(['pantry.wishlist.json']);
  });

  it('a field this code does not know survives load then save', async () => {
    const base = aList();
    const written = {
      version: 1,
      ...base,
      topExtra: { nested: [1, 2] },
      wishes: [
        {
          ...base.wishes[0],
          wishExtra: 'keep me',
          answer: { ...base.wishes[0]?.answer, answerExtra: 7 },
        },
        base.wishes[1],
      ],
    };
    await writeFile(file, JSON.stringify(written), 'utf8');
    const store = new WishlistFileStore(file, log);

    const { list, startedAgain } = await store.load();
    expect(startedAgain).toBe(false);
    await store.save(list);

    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(written);
    expect(await readdir(folder)).toEqual(['pantry.wishlist.json']);
  });

  it('invalid JSON is set aside: the original bytes are in the .unreadable-* file, startedAgain is true', async () => {
    const bytes = '{"version":1,"wishes":[{"id":"w1","text":"SECRET-wish';
    await writeFile(file, bytes, 'utf8');

    expect(await new WishlistFileStore(file, log).load()).toEqual({
      list: EMPTY_WISHLIST,
      startedAgain: true,
    });

    const names = await readdir(folder);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^pantry\.wishlist\.json\.unreadable-\d+$/);
    expect(await readFile(path.join(folder, names[0] as string), 'utf8')).toBe(bytes);
  });

  it.each([
    ['a missing field', () => ({ version: 1, wishes: [], startedAgainAt: '' })],
    ['a wrong type', () => ({ version: 1, wishes: 'no', startedAgainAt: '', gaveUpAdId: '' })],
    [
      'a wish without text',
      () => ({
        version: 1,
        wishes: [{ id: 'w1', addedAt: '', answer: null }],
        startedAgainAt: '',
        gaveUpAdId: '',
      }),
    ],
    [
      'an answer of the wrong type',
      () => ({
        version: 1,
        wishes: [{ id: 'w1', text: 'Hummus', addedAt: '', answer: { adId: 1 } }],
        startedAgainAt: '',
        gaveUpAdId: '',
      }),
    ],
    ['no version', () => ({ wishes: [], startedAgainAt: '', gaveUpAdId: '' })],
    ['version 0', () => ({ version: 0, wishes: [], startedAgainAt: '', gaveUpAdId: '' })],
    ['an array', () => []],
    ['null', () => null],
  ])('a wrong shape (%s) is set aside the same way', async (_label, build) => {
    const bytes = JSON.stringify(build());
    await writeFile(file, bytes, 'utf8');

    expect(await new WishlistFileStore(file, log).load()).toEqual({
      list: EMPTY_WISHLIST,
      startedAgain: true,
    });

    const names = await readdir(folder);
    expect(names).toEqual([expect.stringMatching(/^pantry\.wishlist\.json\.unreadable-\d+$/)]);
    expect(await readFile(path.join(folder, names[0] as string), 'utf8')).toBe(bytes);
  });

  it('version 2 throws WishlistUnreadableError and the file is byte-for-byte unchanged', async () => {
    const bytes = JSON.stringify({ version: 2, wishes: [{ shape: 'unknown' }] });
    await writeFile(file, bytes, 'utf8');
    const store = new WishlistFileStore(file, log);

    const error = await store.load().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(WishlistUnreadableError);
    expect((error as WishlistUnreadableError).kind).toBe('newer_version');
    expect(await readdir(folder)).toEqual(['pantry.wishlist.json']);
    expect(await readFile(file, 'utf8')).toBe(bytes);
    expect(lines).toEqual([]);
  });

  it('a read error other than ENOENT throws WishlistUnreadableError and nothing is renamed', async () => {
    // Reading a folder as a file fails with EISDIR, which is not a damaged file.
    const directory = path.join(folder, 'pantry.wishlist.json');
    await mkdir(directory);
    await writeFile(path.join(directory, 'inside.txt'), 'x', 'utf8');

    const error = await new WishlistFileStore(directory, log)
      .load()
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(WishlistUnreadableError);
    expect((error as WishlistUnreadableError).kind).toBe('EISDIR');
    expect(await readdir(folder)).toEqual(['pantry.wishlist.json']);
    expect(await readdir(directory)).toEqual(['inside.txt']);
    expect(lines).toEqual([]);
  });

  it('the set-aside log line names the file and not its content', async () => {
    await writeFile(file, '{"wishes":[{"text":"SECRET-wish"', 'utf8');

    await new WishlistFileStore(file, log).load();

    expect(lines).toEqual([
      'The wishlist file pantry.wishlist.json was set aside because it is not valid JSON.',
    ]);
  });

  it('a failed set-aside rename throws WishlistUnreadableError and leaves the file where it is', async () => {
    const bytes = 'not json';
    await writeFile(file, bytes, 'utf8');
    const store = new WishlistFileStore(file, log, {
      rename: async () => {
        throw errno('EPERM');
      },
      sleep: async () => {},
    });

    const error = await store.load().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(WishlistUnreadableError);
    expect((error as WishlistUnreadableError).kind).toBe('EPERM');
    expect(await readFile(file, 'utf8')).toBe(bytes);
    expect(lines).toEqual([]);
  });
});

describe('WishlistFileStore.save', () => {
  it('creates the parent folder when it is missing', async () => {
    const nested = path.join(folder, 'data', 'pantry.wishlist.json');
    await new WishlistFileStore(nested, log).save(aList());

    expect((await new WishlistFileStore(nested, log).load()).list).toEqual(aList());
  });

  it('a failed rename leaves the old file and removes the temp file', async () => {
    await new WishlistFileStore(file, log).save(aList());
    const before = await readFile(file, 'utf8');

    const failing = new WishlistFileStore(file, log, {
      rename: async () => {
        throw errno('EPERM');
      },
      sleep: async () => {},
    });

    await expect(failing.save({ ...aList(), gaveUpAdId: 'ad_9' })).rejects.toMatchObject({
      code: 'EPERM',
    });

    expect(await readFile(file, 'utf8')).toBe(before);
    expect(await readdir(folder)).toEqual(['pantry.wishlist.json']);
  });

  it('retries a rename that another program holds up, then succeeds', async () => {
    const pauses: number[] = [];
    let calls = 0;
    const store = new WishlistFileStore(file, log, {
      rename: async (from, to) => {
        calls += 1;
        if (calls <= 2) throw errno('EBUSY');
        await rename(from, to);
      },
      sleep: async (ms) => {
        pauses.push(ms);
      },
    });

    await store.save(aList());

    expect(calls).toBe(3);
    expect(pauses).toEqual([50, 100]);
    expect((await store.load()).list).toEqual(aList());
    expect(await readdir(folder)).toEqual(['pantry.wishlist.json']);
  });
});

describe('MemoryWishlistStore', () => {
  it('starts empty and keeps a copy, so changing the list afterwards changes nothing stored', async () => {
    const store = new MemoryWishlistStore();
    expect(await store.load()).toEqual({ list: EMPTY_WISHLIST, startedAgain: false });

    const list = aList();
    await store.save(list);
    list.wishes[0]!.text = 'Changed';

    expect((await store.load()).list.wishes[0]?.text).toBe('Hummus');
  });
});
