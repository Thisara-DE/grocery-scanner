// Where the operations journal is kept. The journal is the only thing stored: every other table
// is rebuilt from it by replaying (see domain/apply.ts). A store therefore only has to load the
// journal and save a new one.

import type { OperationRecord, PantryState } from '../domain/records';

export interface PantryStore {
  /** Every operation committed so far, oldest first. An empty journal is `[]`. */
  load(): Promise<OperationRecord[]>;
  /**
   * Saves one new operation. `next` is the whole state after it, so a store that also keeps
   * the derived tables (a future Google Sheets store) can write everything in one batch. If this
   * rejects, nothing was saved.
   */
  commit(operation: OperationRecord, next: PantryState): Promise<void>;
}

/** The stored journal cannot be read as a journal: damaged, hand-edited, or from a newer app. */
export class StoreCorruptError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'StoreCorruptError';
  }
}

/** Keeps the journal in memory. Used by tests, and as the simplest possible store. */
export class MemoryStore implements PantryStore {
  private operations: OperationRecord[];

  constructor(operations: readonly OperationRecord[] = []) {
    // Copy, so the caller's array (and its rows) can never change what is stored.
    this.operations = structuredClone([...operations]);
  }

  load(): Promise<OperationRecord[]> {
    return Promise.resolve(structuredClone(this.operations));
  }

  commit(_operation: OperationRecord, next: PantryState): Promise<void> {
    this.operations = structuredClone(next.operations);
    return Promise.resolve();
  }
}
