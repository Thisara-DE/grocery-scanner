// The single write path into the pantry. Every change, from the API or anywhere else, goes
// through `execute`, which runs one command at a time: check, apply, save, then swap in the new
// state. Reads (`snapshot`) never wait and never see a half-finished change.

import { applyCommand, replay, RuleError } from '../domain/apply';
import { CommandSchema, type Command } from '../domain/commands';
import { MESSAGE_CHOOSE_PLACE, PLACES, placeFor } from '../domain/places';
import type {
  DateRecord,
  MovementRecord,
  PantryState,
  ProductRecord,
  ScanRecord,
  StockRecord,
} from '../domain/records';
import { StoreCorruptError, type PantryStore } from './store';

/** The same operation id was used again for a different command. */
export class OperationConflictError extends Error {
  constructor(operationId: string) {
    super(`Operation ${operationId} was already used for a different command`);
    this.name = 'OperationConflictError';
  }
}

/** What the background sorter is doing, for the Current stock page. */
export interface SortingStatus {
  state: 'off' | 'working' | 'paused';
  /** Products the sorter has stopped trying. */
  gaveUp: string[];
}

/** What the snapshot says before a sorter has been plugged in (or when there is none). */
const SORTING_OFF: SortingStatus = { state: 'off', gaveUp: [] };

/** What the pages need to draw the pantry. It is a copy: changing it changes nothing. */
export interface PantrySnapshot {
  products: ProductRecord[];
  stock: StockRecord[];
  dates: DateRecord[];
  movements: MovementRecord[];
  scans: ScanRecord[];
  /** How many operations have been applied. It goes up by one with every accepted command. */
  revision: number;
  /** The household's calendar date, YYYY-MM-DD, in the configured time zone. */
  today: string;
  sorting: SortingStatus;
}

export interface ExecuteResult {
  operationId: string;
  /** True when this operation id was already applied, so nothing was done this time. */
  replayed: boolean;
  snapshot: PantrySnapshot;
}

export class PantryService {
  private state: PantryState | null = null;
  // Each command waits for the one before it. The tail never rejects, so one failure cannot
  // block the commands behind it.
  private queue: Promise<unknown> = Promise.resolve();
  private readonly dateFormat: Intl.DateTimeFormat;
  private sortingStatus: () => SortingStatus = () => SORTING_OFF;
  private readonly committedListeners: Array<(command: Command) => void> = [];

  constructor(
    private readonly store: PantryStore,
    private readonly clock: () => Date,
    timeZone: string,
  ) {
    // 'en-CA' writes dates as YYYY-MM-DD. An unknown time zone throws here, at start-up.
    this.dateFormat = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  }

  /** Loads the journal and rebuilds the pantry from it. Nothing is written. */
  async init(): Promise<void> {
    try {
      this.state = replay(await this.store.load());
    } catch (error) {
      if (error instanceof StoreCorruptError) throw error;
      throw new StoreCorruptError('The pantry journal could not be loaded or replayed', {
        cause: error,
      });
    }
  }

  /** Replaces where `snapshot` gets the sorter's status. The sorter plugs itself in at start-up. */
  setSortingStatus(provider: () => SortingStatus): void {
    this.sortingStatus = provider;
  }

  /**
   * Called after every command that was saved (not for a replayed one). A listener that throws is
   * logged and ignored: the command has already succeeded and the person must not see a failure.
   */
  onCommitted(listener: (command: Command) => void): void {
    this.committedListeners.push(listener);
  }

  snapshot(): PantrySnapshot {
    const state = this.requireState();
    return {
      products: structuredClone(state.products),
      stock: structuredClone(state.stock),
      dates: structuredClone(state.dates),
      movements: structuredClone(state.movements),
      scans: structuredClone(state.scans),
      revision: state.operations.length,
      today: this.dateFormat.format(this.clock()),
      sorting: this.currentSorting(),
    };
  }

  /**
   * The sorter's status, copied so a caller cannot change the sorter's own list. If the sorter
   * misbehaves the status is "off": a saved command must never be answered with an error
   * because of the sorter.
   */
  private currentSorting(): SortingStatus {
    try {
      const sorting = this.sortingStatus();
      return { state: sorting.state, gaveUp: [...sorting.gaveUp] };
    } catch (error) {
      console.error('The sorting status could not be read:', error);
      return { state: SORTING_OFF.state, gaveUp: [] };
    }
  }

  execute(command: Command): Promise<ExecuteResult> {
    const result = this.queue.then(() => this.executeNow(command));
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async executeNow(input: Command): Promise<ExecuteResult> {
    const state = this.requireState();
    // The API checks the command too; this keeps the service safe whoever calls it.
    const command = CommandSchema.parse(input);

    // applyCommand does not look for repeats, so this must happen first. The command is already
    // parsed, so its JSON is written the same way as the stored one.
    const seen = state.operations.find((row) => row.operation_id === command.operationId);
    if (seen) {
      if (seen.payload_json !== JSON.stringify(command)) {
        throw new OperationConflictError(command.operationId);
      }
      return { operationId: command.operationId, replayed: true, snapshot: this.snapshot() };
    }

    // New stock goes only to a house place. The check is here, on new commands, and not in the
    // schema or applyCommand, because older journal entries hold free-typed places and must
    // still replay (and their retries, answered above, still succeed).
    if (command.action === 'add' && placeFor(command.location) === null) {
      throw new RuleError('unknown_place', `${MESSAGE_CHOOSE_PLACE}: ${PLACES.join(', ')}`);
    }

    const next = applyCommand(state, command, this.clock().toISOString());
    const operation = next.operations.at(-1);
    if (!operation) throw new Error('applyCommand did not record the operation');

    // The new state is kept only after the store has it. If the store fails, nothing changed.
    await this.store.commit(operation, next);
    this.state = next;
    this.notifyCommitted(command);
    return { operationId: command.operationId, replayed: false, snapshot: this.snapshot() };
  }

  private notifyCommitted(command: Command): void {
    for (const listener of this.committedListeners) {
      try {
        listener(command);
      } catch (error) {
        console.error('A listener of committed commands failed:', error);
      }
    }
  }

  private requireState(): PantryState {
    if (this.state === null) throw new Error('PantryService not initialised');
    return this.state;
  }
}
