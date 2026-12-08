import { describe, expect, it } from 'vitest';
import { applyCommand } from '../domain/apply';
import { emptyState, type OperationRecord } from '../domain/records';
import { addCommand, NOW } from '../domain/test-helpers';
import { MemoryStore, StoreCorruptError } from './store';

// One real journal row, made the same way the service makes it.
function operationRow(n: number): { operation: OperationRecord; operations: OperationRecord[] } {
  const next = applyCommand(emptyState(), addCommand(n), NOW);
  const operation = next.operations[0] as OperationRecord;
  return { operation, operations: next.operations };
}

describe('MemoryStore', () => {
  it('loads an empty journal when nothing was committed', async () => {
    expect(await new MemoryStore().load()).toEqual([]);
  });

  it('starts from the operations it is given', async () => {
    const { operations } = operationRow(1);
    expect(await new MemoryStore(operations).load()).toEqual(operations);
  });

  it('keeps a copy of the starting operations, not the caller array', async () => {
    const { operations } = operationRow(1);
    const store = new MemoryStore(operations);
    operations.length = 0;
    expect(await store.load()).toHaveLength(1);
  });

  it('hands out a copy on load, so a caller cannot change the journal', async () => {
    const { operations } = operationRow(1);
    const store = new MemoryStore(operations);
    const loaded = await store.load();
    loaded.length = 0;
    const [first] = await store.load();
    (first as OperationRecord).action = 'changed';
    expect(await store.load()).toEqual(operations);
  });

  it('stores the journal of the next state on commit', async () => {
    const { operation, operations } = operationRow(1);
    const store = new MemoryStore();
    const next = { ...emptyState(), operations: [...operations] };
    await store.commit(operation, next);
    next.operations.length = 0;
    expect(await store.load()).toEqual(operations);
  });
});

describe('StoreCorruptError', () => {
  it('is an Error with its own name and keeps the original error as cause', () => {
    const original = new SyntaxError('Unexpected end of JSON input');
    const error = new StoreCorruptError('The journal is damaged', { cause: original });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('StoreCorruptError');
    expect(error.cause).toBe(original);
  });
});
