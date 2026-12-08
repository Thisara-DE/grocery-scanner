import { mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyCommand } from '../domain/apply';
import { emptyState, type OperationRecord } from '../domain/records';
import { addCommand, NOW, uuid } from '../domain/test-helpers';
import { FileStore } from './file-store';
import { PantryService } from './service';
import { StoreCorruptError } from './store';

let folder: string;
let file: string;

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'pantry-file-store-'));
  file = path.join(folder, 'pantry.json');
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

function journalOf(count: number) {
  let state = emptyState();
  for (let n = 1; n <= count; n += 1) state = applyCommand(state, addCommand(n), NOW);
  return state;
}

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

describe('FileStore.load', () => {
  it('loads a missing file as an empty journal', async () => {
    expect(await new FileStore(file).load()).toEqual([]);
  });

  it('throws StoreCorruptError for truncated JSON and leaves the file bytes unchanged', async () => {
    const bytes = '{"version":1,"operations":[';
    await writeFile(file, bytes, 'utf8');

    const error = await new FileStore(file).load().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(StoreCorruptError);
    expect((error as StoreCorruptError).cause).toBeInstanceOf(SyntaxError);
    expect(await readFile(file, 'utf8')).toBe(bytes);
  });

  it.each([
    ['an unknown version', { version: 2, operations: [] }],
    ['a missing version', { operations: [] }],
    ['an extra top-level key', { version: 1, operations: [], extra: true }],
    ['operations that are not a list', { version: 1, operations: {} }],
    [
      'a row with a missing field',
      { version: 1, operations: [{ operation_id: 'a', action: 'add', occurred_at: NOW }] },
    ],
    [
      'a row with a non-string field',
      {
        version: 1,
        operations: [{ operation_id: 'a', action: 'add', occurred_at: NOW, payload_json: 5 }],
      },
    ],
    [
      'a row with an extra field',
      {
        version: 1,
        operations: [
          { operation_id: 'a', action: 'add', occurred_at: NOW, payload_json: '{}', extra: 'x' },
        ],
      },
    ],
  ])('throws StoreCorruptError for %s', async (_label, content) => {
    await writeFile(file, JSON.stringify(content), 'utf8');
    await expect(new FileStore(file).load()).rejects.toBeInstanceOf(StoreCorruptError);
  });

  it('lets other read errors through unchanged', async () => {
    // Reading a folder as a file fails with EISDIR, which is not a damaged journal.
    const error = await new FileStore(folder).load().catch((caught: unknown) => caught);

    expect(error).not.toBeInstanceOf(StoreCorruptError);
    expect((error as NodeJS.ErrnoException).code).toBe('EISDIR');
  });
});

describe('FileStore.commit', () => {
  it('writes version 1 and the operations as pretty JSON with a trailing newline', async () => {
    const next = journalOf(1);
    await new FileStore(file).commit(next.operations[0] as OperationRecord, next);

    expect(await readFile(file, 'utf8')).toBe(
      `${JSON.stringify({ version: 1, operations: next.operations }, null, 2)}\n`,
    );
  });

  it('round-trips the journal through a new FileStore', async () => {
    const next = journalOf(2);
    await new FileStore(file).commit(next.operations[1] as OperationRecord, next);

    expect(await new FileStore(file).load()).toEqual(next.operations);
  });

  it('replaces an earlier file and leaves no temp file behind', async () => {
    const one = journalOf(1);
    const two = journalOf(2);
    const store = new FileStore(file);
    await store.commit(one.operations[0] as OperationRecord, one);
    await store.commit(two.operations[1] as OperationRecord, two);

    expect(await store.load()).toEqual(two.operations);
    expect(await readdir(folder)).toEqual(['pantry.json']);
  });

  it('creates the parent folder when it is missing', async () => {
    const nested = path.join(folder, 'data', 'household', 'pantry.json');
    const next = journalOf(1);
    await new FileStore(nested).commit(next.operations[0] as OperationRecord, next);

    expect(await new FileStore(nested).load()).toEqual(next.operations);
  });

  it('writes the temp file in the same folder as <file>.<hex>.tmp', async () => {
    const seen: string[] = [];
    const store = new FileStore(file, {
      rename: async (from, to) => {
        seen.push(from);
        await rename(from, to);
      },
      sleep: async () => {},
    });
    const next = journalOf(1);
    await store.commit(next.operations[0] as OperationRecord, next);

    expect(seen).toHaveLength(1);
    expect(path.dirname(seen[0] as string)).toBe(folder);
    expect(path.basename(seen[0] as string)).toMatch(/^pantry\.json\.[0-9a-f]+\.tmp$/);
  });

  describe('when the rename is held up by another program', () => {
    it.each(['EPERM', 'EBUSY', 'EACCES'])(
      'retries after %s with a growing pause, then succeeds',
      async (code) => {
        const pauses: number[] = [];
        let calls = 0;
        const store = new FileStore(file, {
          rename: async (from, to) => {
            calls += 1;
            if (calls <= 2) throw errno(code);
            await rename(from, to);
          },
          sleep: async (ms) => {
            pauses.push(ms);
          },
        });
        const next = journalOf(1);
        await store.commit(next.operations[0] as OperationRecord, next);

        expect(calls).toBe(3);
        expect(pauses).toEqual([50, 100]);
        expect(await store.load()).toEqual(next.operations);
        expect(await readdir(folder)).toEqual(['pantry.json']);
      },
    );

    it('gives up after 5 retries, deletes the temp file and throws the last error', async () => {
      const pauses: number[] = [];
      let calls = 0;
      const store = new FileStore(file, {
        rename: async () => {
          calls += 1;
          throw errno('EBUSY');
        },
        sleep: async (ms) => {
          pauses.push(ms);
        },
      });
      const next = journalOf(1);

      await expect(store.commit(next.operations[0] as OperationRecord, next)).rejects.toMatchObject(
        { code: 'EBUSY' },
      );

      expect(calls).toBe(6);
      expect(pauses).toEqual([50, 100, 200, 400, 800]);
      expect(await readdir(folder)).toEqual([]);
    });

    it('does not retry other errors, and still deletes the temp file', async () => {
      const pauses: number[] = [];
      let calls = 0;
      const store = new FileStore(file, {
        rename: async () => {
          calls += 1;
          throw errno('ENOSPC');
        },
        sleep: async (ms) => {
          pauses.push(ms);
        },
      });
      const next = journalOf(1);

      await expect(store.commit(next.operations[0] as OperationRecord, next)).rejects.toMatchObject(
        { code: 'ENOSPC' },
      );

      expect(calls).toBe(1);
      expect(pauses).toEqual([]);
      expect(await readdir(folder)).toEqual([]);
    });

    it('keeps the earlier file intact when the rename finally fails', async () => {
      const one = journalOf(1);
      await new FileStore(file).commit(one.operations[0] as OperationRecord, one);
      const before = await readFile(file, 'utf8');

      const store = new FileStore(file, {
        rename: async () => {
          throw errno('EPERM');
        },
        sleep: async () => {},
      });
      const two = journalOf(2);
      await expect(store.commit(two.operations[1] as OperationRecord, two)).rejects.toThrow();

      expect(await readFile(file, 'utf8')).toBe(before);
    });
  });
});

describe('a household file through PantryService', () => {
  const clock = () => new Date(NOW);

  it('keeps a leading-zero barcode as a string after a restart', async () => {
    const first = new PantryService(new FileStore(file), clock, 'UTC');
    await first.init();
    await first.execute(
      addCommand(1, {
        product: { newProduct: { name: 'Chickpeas', barcode: '036000291452' } },
      }),
    );

    // A fresh store and service, as after a restart.
    const second = new PantryService(new FileStore(file), clock, 'UTC');
    await second.init();

    expect(second.snapshot().products[0]?.original_barcode).toBe('036000291452');
    expect(second.snapshot().revision).toBe(1);
  });

  it('refuses to start on a damaged file and never writes to it', async () => {
    const bytes = '{"version":1,"operations":[';
    await writeFile(file, bytes, 'utf8');

    const service = new PantryService(new FileStore(file), clock, 'UTC');
    await expect(service.init()).rejects.toBeInstanceOf(StoreCorruptError);

    expect(await readFile(file, 'utf8')).toBe(bytes);
    expect(await readdir(folder)).toEqual(['pantry.json']);
  });

  it('answers a repeated operation id from the file without writing again', async () => {
    const service = new PantryService(new FileStore(file), clock, 'UTC');
    await service.init();
    await service.execute(addCommand(1));
    const before = await readFile(file, 'utf8');

    const restarted = new PantryService(new FileStore(file), clock, 'UTC');
    await restarted.init();
    const result = await restarted.execute(addCommand(1));

    expect(result.replayed).toBe(true);
    expect(result.operationId).toBe(uuid(1));
    expect(await readFile(file, 'utf8')).toBe(before);
  });
});
