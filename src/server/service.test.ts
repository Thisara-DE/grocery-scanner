import { describe, expect, it, vi } from 'vitest';
import { RuleError } from '../domain/apply';
import type { Command } from '../domain/commands';
import type { OperationRecord, PantryState } from '../domain/records';
import {
  addCommand,
  consumeCommand,
  NOW,
  recountCommand,
  run,
  stk,
  uuid,
  undoCommand,
} from '../domain/test-helpers';
import { OperationConflictError, PantryService, type SortingStatus } from './service';
import { MemoryStore, StoreCorruptError, type PantryStore } from './store';

const clock = () => new Date(NOW);

async function startedService(store: PantryStore = new MemoryStore()) {
  const service = new PantryService(store, clock, 'UTC');
  await service.init();
  return service;
}

/** A store whose next commits can be told to fail, built here so MemoryStore stays plain. */
class FlakyStore extends MemoryStore {
  failuresLeft = 0;

  override commit(operation: OperationRecord, next: PantryState): Promise<void> {
    if (this.failuresLeft > 0) {
      this.failuresLeft -= 1;
      return Promise.reject(new Error('disk full'));
    }
    return super.commit(operation, next);
  }
}

describe('PantryService before init', () => {
  it('refuses execute and snapshot', async () => {
    const service = new PantryService(new MemoryStore(), clock, 'UTC');

    await expect(service.execute(addCommand(1))).rejects.toThrow('PantryService not initialised');
    expect(() => service.snapshot()).toThrow('PantryService not initialised');
  });
});

describe('PantryService places', () => {
  it('refuses new stock in a place that is not a house place, and keeps nothing', async () => {
    const service = await startedService();

    const refused = service.execute(addCommand(1, { location: 'Garage shelf' }));
    await expect(refused).rejects.toBeInstanceOf(RuleError);
    await expect(refused).rejects.toMatchObject({ code: 'unknown_place' });
    expect(service.snapshot().revision).toBe(0);
  });

  it('takes a house place in any capitals or spaces', async () => {
    const service = await startedService();

    await service.execute(addCommand(1, { location: 'basement ' }));

    expect(service.snapshot().stock).toHaveLength(1);
  });

  it('still rebuilds older entries in other places from the journal, and answers their retries', async () => {
    const older = addCommand(1, { location: 'Garage shelf' });
    const state = run(older);
    const service = await startedService(new MemoryStore(state.operations));

    expect(service.snapshot().stock[0]?.location).toBe('Garage shelf');
    await expect(service.execute(older)).resolves.toMatchObject({ replayed: true });
  });
});

describe('PantryService.init', () => {
  it('starts empty on an empty journal', async () => {
    const snapshot = (await startedService()).snapshot();

    expect(snapshot.revision).toBe(0);
    expect(snapshot.products).toEqual([]);
    expect(snapshot.stock).toEqual([]);
  });

  it('rebuilds the pantry from the journal', async () => {
    const state = run(addCommand(1), consumeCommand(2, stk(1), 1));
    const snapshot = (await startedService(new MemoryStore(state.operations))).snapshot();

    expect(snapshot.revision).toBe(2);
    expect(snapshot.stock[0]?.package_count).toBe(1);
    expect(snapshot.movements).toHaveLength(2);
  });

  it('turns a journal row that cannot be replayed into StoreCorruptError, with the cause', async () => {
    const bad: OperationRecord = {
      operation_id: uuid(1),
      action: 'add',
      occurred_at: NOW,
      payload_json: 'not json',
    };
    const store = new MemoryStore([bad]);
    const commit = vi.spyOn(store, 'commit');

    const error = await new PantryService(store, clock, 'UTC').init().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(StoreCorruptError);
    expect((error as StoreCorruptError).cause).toBeInstanceOf(SyntaxError);
    expect(commit).not.toHaveBeenCalled();
  });

  it('turns a journal that breaks a rule into StoreCorruptError', async () => {
    // A use of stock that was never added: each row is valid alone, the whole is not.
    const state = run(addCommand(1), consumeCommand(2, stk(1), 1));
    const useOnly = [state.operations[1] as OperationRecord];

    const error = await new PantryService(new MemoryStore(useOnly), clock, 'UTC')
      .init()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(StoreCorruptError);
    expect((error as StoreCorruptError).cause).toBeInstanceOf(RuleError);
  });

  it('turns a load failure into StoreCorruptError, with the cause', async () => {
    const failure = new Error('read failed');
    const store: PantryStore = {
      load: () => Promise.reject(failure),
      commit: () => Promise.resolve(),
    };

    const error = await new PantryService(store, clock, 'UTC').init().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(StoreCorruptError);
    expect((error as StoreCorruptError).cause).toBe(failure);
  });
});

describe('PantryService.execute', () => {
  it('applies a command, commits it and returns the new snapshot', async () => {
    const store = new MemoryStore();
    const service = await startedService(store);

    const result = await service.execute(addCommand(1));

    expect(result.operationId).toBe(uuid(1));
    expect(result.replayed).toBe(false);
    expect(result.snapshot.revision).toBe(1);
    expect(result.snapshot.stock[0]?.package_count).toBe(2);
    expect(await store.load()).toHaveLength(1);
  });

  it('records the clock time as occurred_at', async () => {
    const store = new MemoryStore();
    await (await startedService(store)).execute(addCommand(1));

    expect((await store.load())[0]?.occurred_at).toBe(NOW);
  });

  it('re-validates the command and does not commit a bad one', async () => {
    const store = new MemoryStore();
    const service = await startedService(store);
    const bad = { ...addCommand(1), quantity: 0 } as Command;

    await expect(service.execute(bad)).rejects.toMatchObject({ name: 'ZodError' });
    expect(await store.load()).toEqual([]);
  });

  describe('a repeated operation id', () => {
    it('with the same payload leaves the quantity at 2 and answers replayed: true', async () => {
      const store = new MemoryStore();
      const service = await startedService(store);
      const commit = vi.spyOn(store, 'commit');

      const first = await service.execute(addCommand(1));
      const second = await service.execute(addCommand(1));

      expect(first.replayed).toBe(false);
      expect(second.replayed).toBe(true);
      expect(second.snapshot.stock).toHaveLength(1);
      expect(second.snapshot.stock[0]?.package_count).toBe(2);
      expect(second.snapshot.revision).toBe(1);
      expect(commit).toHaveBeenCalledTimes(1);
    });

    it('with a different payload throws OperationConflictError and changes nothing', async () => {
      const store = new MemoryStore();
      const service = await startedService(store);
      await service.execute(addCommand(1));

      await expect(service.execute(addCommand(1, { quantity: 3 }))).rejects.toBeInstanceOf(
        OperationConflictError,
      );

      expect(service.snapshot().revision).toBe(1);
      expect(service.snapshot().stock[0]?.package_count).toBe(2);
      expect(await store.load()).toHaveLength(1);
    });

    it('is recognised before the rules run: a replayed use of the last can does not fail', async () => {
      const service = await startedService();
      await service.execute(addCommand(1, { quantity: 1 }));
      await service.execute(consumeCommand(2, stk(1), 1));

      // Applied again, this would throw insufficient_stock; as a replay it must not be applied.
      const replay = await service.execute(consumeCommand(2, stk(1), 1));

      expect(replay.replayed).toBe(true);
      expect(replay.snapshot.stock[0]?.package_count).toBe(0);
      expect(replay.snapshot.movements).toHaveLength(2);
    });

    it('is recognised after a restart, because the journal is replayed', async () => {
      const store = new MemoryStore();
      await (await startedService(store)).execute(addCommand(1));

      const restarted = await startedService(store);

      expect((await restarted.execute(addCommand(1))).replayed).toBe(true);
      await expect(restarted.execute(addCommand(1, { quantity: 3 }))).rejects.toBeInstanceOf(
        OperationConflictError,
      );
    });
  });

  describe('one command at a time', () => {
    it('lets only one of two concurrent uses of the last can succeed', async () => {
      const service = await startedService();
      await service.execute(addCommand(1, { quantity: 1 }));

      const results = await Promise.allSettled([
        service.execute(consumeCommand(2, stk(1), 1)),
        service.execute(consumeCommand(3, stk(1), 1)),
      ]);

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.reason).toBeInstanceOf(RuleError);
      expect(rejected[0]?.reason).toMatchObject({ code: 'insufficient_stock' });
      expect(service.snapshot().stock[0]?.package_count).toBe(0);
    });

    it('runs a command after one that failed with a rule error', async () => {
      const service = await startedService();

      const results = await Promise.allSettled([
        service.execute(consumeCommand(1, stk(9), 1)),
        service.execute(addCommand(2)),
      ]);

      expect(results[0]).toMatchObject({ status: 'rejected' });
      expect(results[1]).toMatchObject({ status: 'fulfilled' });
      expect(service.snapshot().revision).toBe(1);
    });

    it('runs a command after one that was a conflict', async () => {
      const service = await startedService();
      await service.execute(addCommand(1));

      const results = await Promise.allSettled([
        service.execute(addCommand(1, { quantity: 3 })),
        service.execute(addCommand(2)),
      ]);

      expect(results[0]).toMatchObject({ status: 'rejected' });
      expect(results[1]).toMatchObject({ status: 'fulfilled' });
      expect(service.snapshot().revision).toBe(2);
    });

    it('applies queued commands in the order they were given', async () => {
      const service = await startedService();

      await Promise.all([
        service.execute(addCommand(1, { quantity: 5 })),
        service.execute(consumeCommand(2, stk(1), 2)),
        service.execute(recountCommand(3, stk(1), 4)),
      ]);

      expect(service.snapshot().stock[0]?.package_count).toBe(4);
      expect(service.snapshot().revision).toBe(3);
    });
  });

  describe('when the store fails to commit', () => {
    it('leaves the snapshot unchanged, propagates the error, and a retry succeeds once', async () => {
      const store = new FlakyStore();
      const service = await startedService(store);
      await service.execute(addCommand(1));
      const before = service.snapshot();

      store.failuresLeft = 1;
      await expect(service.execute(addCommand(2))).rejects.toThrow('disk full');
      expect(service.snapshot()).toEqual(before);
      expect(service.snapshot().revision).toBe(1);

      const retry = await service.execute(addCommand(2));
      expect(retry.replayed).toBe(false);
      expect(retry.snapshot.revision).toBe(2);
      expect(await store.load()).toHaveLength(2);

      // The same command again is now a replay, not a third add.
      expect((await service.execute(addCommand(2))).replayed).toBe(true);
      expect(service.snapshot().revision).toBe(2);
    });

    it('runs a later command after the failed one', async () => {
      const store = new FlakyStore();
      const service = await startedService(store);

      store.failuresLeft = 1;
      const failed = service.execute(addCommand(1));
      const later = service.execute(addCommand(2));

      await expect(failed).rejects.toThrow('disk full');
      expect((await later).snapshot.revision).toBe(1);
    });
  });

  describe('onCommitted', () => {
    it('fires once per saved command and not for a replayed one', async () => {
      const service = await startedService();
      const listener = vi.fn();
      service.onCommitted(listener);

      await service.execute(addCommand(1));
      await service.execute(addCommand(1));
      await service.execute(addCommand(2));

      expect(listener).toHaveBeenCalledTimes(2);
      expect(listener).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ operationId: uuid(1) }),
      );
      expect(listener).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ operationId: uuid(2) }),
      );
    });

    it('runs after the new state is kept', async () => {
      const service = await startedService();
      let revisionSeen = -1;
      service.onCommitted(() => {
        revisionSeen = service.snapshot().revision;
      });

      await service.execute(addCommand(1));

      expect(revisionSeen).toBe(1);
    });

    it('is not called for a command that failed', async () => {
      const store = new FlakyStore();
      const service = await startedService(store);
      const listener = vi.fn();
      service.onCommitted(listener);

      store.failuresLeft = 1;
      await expect(service.execute(addCommand(1))).rejects.toThrow('disk full');
      await expect(service.execute(consumeCommand(2, stk(9), 1))).rejects.toBeInstanceOf(RuleError);

      expect(listener).not.toHaveBeenCalled();
    });

    it('a listener that throws does not fail the command, or stop the next listener', async () => {
      const service = await startedService();
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const after = vi.fn();
      service.onCommitted(() => {
        throw new Error('listener broke');
      });
      service.onCommitted(after);

      const result = await service.execute(addCommand(1));

      expect(result.replayed).toBe(false);
      expect(result.snapshot.revision).toBe(1);
      expect(after).toHaveBeenCalledTimes(1);
      expect(logged).toHaveBeenCalledTimes(1);
      logged.mockRestore();
    });
  });

  it('supports undo through the same path', async () => {
    const service = await startedService();
    await service.execute(addCommand(1));
    await service.execute(consumeCommand(2, stk(1), 1));

    const result = await service.execute(undoCommand(3, 2));

    expect(result.snapshot.stock[0]?.package_count).toBe(2);
  });
});

describe('PantryService.snapshot', () => {
  it('lists the rows the pages need, the revision and today, and nothing else', async () => {
    const service = await startedService();
    await service.execute(addCommand(1));

    expect(Object.keys(service.snapshot()).sort()).toEqual([
      'dates',
      'movements',
      'products',
      'revision',
      'scans',
      'sorting',
      'stock',
      'today',
    ]);
  });

  it('says sorting is off until a provider is set', async () => {
    const service = await startedService();

    expect(service.snapshot().sorting).toEqual({ state: 'off', gaveUp: [] });
  });

  it('asks the provider every time, in snapshot and in execute', async () => {
    const service = await startedService();
    let state: SortingStatus['state'] = 'working';
    service.setSortingStatus(() => ({ state, gaveUp: ['Salt'] }));

    expect(service.snapshot().sorting).toEqual({ state: 'working', gaveUp: ['Salt'] });
    state = 'paused';
    expect(service.snapshot().sorting.state).toBe('paused');
    expect((await service.execute(addCommand(1))).snapshot.sorting.state).toBe('paused');
  });

  it('a sorting provider that throws does not fail a saved command', async () => {
    const service = await startedService();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    service.setSortingStatus(() => {
      throw new Error('sorter broke');
    });

    const result = await service.execute(addCommand(1));

    expect(result.replayed).toBe(false);
    expect(result.snapshot.revision).toBe(1);
    expect(result.snapshot.sorting).toEqual({ state: 'off', gaveUp: [] });
    expect(service.snapshot().sorting).toEqual({ state: 'off', gaveUp: [] });
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it('hands out a copy of the given-up list, so a caller cannot change the sorter', async () => {
    const service = await startedService();
    const gaveUp = ['Salt'];
    service.setSortingStatus(() => ({ state: 'working', gaveUp }));

    service.snapshot().sorting.gaveUp.push('Pepper');

    expect(gaveUp).toEqual(['Salt']);
    expect(service.snapshot().sorting.gaveUp).toEqual(['Salt']);
  });

  it('returns copies, so changing one cannot change the service', async () => {
    const service = await startedService();
    await service.execute(addCommand(1));

    const snapshot = service.snapshot();
    snapshot.products.length = 0;
    snapshot.stock[0]!.package_count = 99;
    snapshot.revision = 42;

    const fresh = service.snapshot();
    expect(fresh.products).toHaveLength(1);
    expect(fresh.stock[0]?.package_count).toBe(2);
    expect(fresh.revision).toBe(1);
  });

  it('returns copies from execute as well', async () => {
    const service = await startedService();
    const result = await service.execute(addCommand(1));

    result.snapshot.stock[0]!.package_count = 99;

    expect(service.snapshot().stock[0]?.package_count).toBe(2);
  });

  describe('today', () => {
    // 23:30 UTC on 8 December is still the 8th in New York and already the 9th in Tokyo.
    const lateEvening = () => new Date('2026-12-08T23:30:00Z');

    it.each([
      ['America/New_York', '2026-12-08'],
      ['Asia/Tokyo', '2026-12-09'],
      ['UTC', '2026-12-08'],
    ])('is the date in %s', async (timeZone, expected) => {
      const service = new PantryService(new MemoryStore(), lateEvening, timeZone);
      await service.init();

      expect(service.snapshot().today).toBe(expected);
    });

    it('follows the clock', async () => {
      let now = new Date('2026-12-08T23:30:00Z');
      const service = new PantryService(new MemoryStore(), () => now, 'America/New_York');
      await service.init();
      expect(service.snapshot().today).toBe('2026-12-08');

      now = new Date('2026-12-09T05:30:00Z');
      expect(service.snapshot().today).toBe('2026-12-09');
    });

    it('rejects an unknown time zone when the service is built', () => {
      expect(() => new PantryService(new MemoryStore(), clock, 'Mars/Olympus')).toThrow(RangeError);
    });
  });
});
