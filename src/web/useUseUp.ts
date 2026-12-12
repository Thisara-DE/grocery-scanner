// The state and actions behind the Use up screen: a barcode is read, one package comes off the
// pantry, and a card says so. The page itself only draws it.
//
// The same two rules as useAddEntry keep a shaky connection from doing damage:
//  - one attempt has ONE operation id, used for every try, so a retry after a timeout can never
//    take two packages (the server answers a repeat with the first result);
//  - while one post is in flight, everything else that would send something is ignored; the one
//    exception is a typed or scanner code, which has no camera to pause, so one is held and run
//    when the post is done.

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { Command, ScanProfile } from '../domain/commands';
import type { PantryRow } from '../domain/view';
import type { PantrySnapshot } from '../server/service';
import { ApiError, postOperation } from './api';
import { describeDate } from './dates';
import { isUncertainFailure, messageFor } from './messages';
import { chooseStock } from './scan/chooseStock';
import { usePantry } from './usePantry';

export interface VisitEntry {
  /**
   * Names the card, and is what Undo undoes. A card that took something has the id of that `use`;
   * the cards that changed nothing have an id made up to tell them apart.
   */
  operationId: string;
  kind: 'took' | 'threw_away' | 'undone' | 'not_product' | 'none' | 'failed';
  title: string;
  /** The second line, or null when the card has none. */
  detail: string | null;
  canUndo: boolean;
  /** True when sending the same thing again can still work (the answer may have been lost). */
  canRetry: boolean;
  /** Why the last Undo on this card failed, if it did. */
  error: string | null;
  /** What was scanned, so "+1 more" can look for the same code again. */
  raw: string;
  profile: ScanProfile;
  /** The row the package came from, or null on a card that took nothing. */
  row: PantryRow | null;
}

/** One post, and what the page shows when it works or does not. */
interface Attempt {
  /** Sent as it is on every try, so its operation id never changes. */
  command: Command;
  /** The card to show once the server has accepted the command. */
  succeeded: (snapshot: PantrySnapshot) => VisitEntry;
  /** The card to show when the server refused it or never answered. */
  failed: (code: string) => VisitEntry;
  /** A card this one takes the place of (a "Took" card that is being corrected). */
  replaces?: string;
}

const PUT_BACK = 'Put back. Could not record it as thrown away.';

// Failures that mean the pantry on screen is out of date (someone else got there first), on top
// of the uncertain ones (the answer was lost). The pantry is loaded again after any of them.
const STALE_CODES: ReadonlySet<string> = new Set(['insufficient_stock', 'unknown_stock']);

const errorCodeOf = (error: unknown) =>
  error instanceof ApiError ? error.code : 'unexpected_response';

/** 'Mutti crushed tomatoes, 28 oz': the name, then the size when it is known. */
const packageName = (row: PantryRow) =>
  row.size_label === '' ? row.name : `${row.name}, ${row.size_label}`;

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** '2 left · best before Jun 2027 · Pantry shelf'; the date part is left out when there is none. */
function detailOf(row: PantryRow, left: number): string {
  const parts = [`${left} left`];
  if (row.earliest_date !== null) {
    const { date_kind, normalized_date, precision } = row.earliest_date;
    parts.push(lowerFirst(describeDate(date_kind, normalized_date, precision)));
  }
  if (row.location !== '') parts.push(row.location);
  return parts.join(' · ');
}

/** What is left in a stock row once the server has answered; a row with nothing left is gone. */
const leftIn = (snapshot: PantrySnapshot, stockId: string) =>
  snapshot.stock.find((stock) => stock.stock_id === stockId)?.package_count ?? 0;

/** A card with everything off: each card changes the fields it needs. */
function plainCard(
  operationId: string,
  scan: { raw: string; profile: ScanProfile },
  fields: Pick<VisitEntry, 'kind' | 'title'> & Partial<VisitEntry>,
): VisitEntry {
  return {
    operationId,
    detail: null,
    canUndo: false,
    canRetry: false,
    error: null,
    row: null,
    ...scan,
    ...fields,
  };
}

export function useUseUp() {
  const { snapshot, apply, refresh } = usePantry();
  // Newest first.
  const [entries, setEntries] = useState<VisitEntry[]>([]);
  const [busy, setBusy] = useState(false);

  // A ref answers "is one already running?" right away; state would only change on the next render.
  const busyRef = useRef(false);
  // The id of the undo for a card, kept until that undo works, so a second press of Undo (or of
  // "Threw it away instead") after a lost answer is the same operation, not a new one.
  const undoIds = useRef(new Map<string, string>());
  // Failed attempts that Retry can send again, by the id of the card that shows the failure.
  const retries = useRef(new Map<string, Attempt>());
  // A typed or scanner code that came while a post was out, or before the pantry had loaded. A
  // scanner sends a whole code in a few milliseconds, so it is kept (one only) and run on its turn.
  const heldCode = useRef<string | null>(null);
  // True while a second typed code was turned away because one is already held.
  const [turnedAway, setTurnedAway] = useState(false);

  /** Puts a card at the top, or in the place of the one it replaces. */
  function show(card: VisitEntry, replaces?: string) {
    setEntries((current) => {
      const at = current.findIndex(
        (entry) => entry.operationId === card.operationId || entry.operationId === replaces,
      );
      if (at === -1) return [card, ...current];
      return current.map((entry, index) => (index === at ? card : entry));
    });
  }

  /** Sends one attempt and shows its card. True when the server accepted it. */
  async function post(attempt: Attempt): Promise<boolean> {
    let snapshotAfter: PantrySnapshot;
    try {
      snapshotAfter = (await postOperation(attempt.command)).snapshot;
    } catch (error) {
      const code = errorCodeOf(error);
      if (isUncertainFailure(code) || STALE_CODES.has(code)) void refresh();
      const card = attempt.failed(code);
      if (card.canRetry) retries.current.set(card.operationId, attempt);
      show(card, attempt.replaces);
      return false;
    }
    apply(snapshotAfter);
    retries.current.delete(attempt.command.operationId);
    show(attempt.succeeded(snapshotAfter), attempt.replaces);
    return true;
  }

  /** Runs `work` unless something is already being sent; nothing else sends until it is done. */
  async function exclusive(work: () => Promise<void>): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await work();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  /** The failure card for an attempt that has no card of its own yet. */
  const failureCard = (
    operationId: string,
    scan: { raw: string; profile: ScanProfile },
    code: string,
  ) =>
    plainCard(operationId, scan, {
      kind: 'failed',
      title: messageFor(code),
      // Retry sends the very same command, which is safe only when the answer may merely be lost.
      canRetry: isUncertainFailure(code),
    });

  function takeAttempt(row: PantryRow, raw: string, profile: ScanProfile): Attempt {
    const operationId = crypto.randomUUID();
    const scan = { raw, profile };
    return {
      command: {
        action: 'use',
        operationId,
        stockId: row.stock_id,
        quantity: 1,
        reason: 'used',
        scan,
      },
      succeeded: (after) =>
        plainCard(operationId, scan, {
          kind: 'took',
          title: `Took 1: ${packageName(row)}`,
          detail: detailOf(row, leftIn(after, row.stock_id)),
          canUndo: true,
          row,
        }),
      failed: (code) => failureCard(operationId, scan, code),
    };
  }

  function noteAttempt(raw: string, profile: ScanProfile, productName: string | null): Attempt {
    const operationId = crypto.randomUUID();
    const scan = { raw, profile };
    return {
      command: { action: 'note_scan', operationId, raw, profile },
      succeeded: () =>
        plainCard(operationId, scan, {
          kind: 'none',
          title: `Not in the pantry: ${productName ?? raw}. Nothing was changed.`,
        }),
      failed: (code) => failureCard(operationId, scan, code),
    };
  }

  /** Undoes what a card did. `afterUndo` is the card to show once it worked. */
  function undoAttempt(entry: VisitEntry, afterUndo: VisitEntry): Attempt {
    let operationId = undoIds.current.get(entry.operationId);
    if (operationId === undefined) {
      operationId = crypto.randomUUID();
      undoIds.current.set(entry.operationId, operationId);
    }
    return {
      command: { action: 'undo', operationId, targetOperationId: entry.operationId },
      succeeded: () => {
        undoIds.current.delete(entry.operationId);
        return afterUndo;
      },
      // The card stays as it was, with the reason, and its Undo button tries again.
      failed: (code) => ({ ...entry, error: messageFor(code) }),
    };
  }

  /** True for an attempt that takes a package because a code was read (not undo or discard). */
  const isTake = (attempt: Attempt) =>
    attempt.command.action === 'use' && attempt.command.scan !== undefined;

  /** Chooses a row for the code in the pantry as it is now, and takes one from it. */
  async function takeFor(raw: string, profile: ScanProfile): Promise<void> {
    // The screen waits for the pantry before it reads anything, so this is only a safety net.
    if (snapshot === null) return;
    const target = chooseStock(snapshot, raw);
    if (target.kind === 'not_product') {
      show(
        plainCard(
          crypto.randomUUID(),
          { raw, profile },
          {
            kind: 'not_product',
            title: 'Not a product barcode. Nothing was changed.',
          },
        ),
      );
      return;
    }
    // The same code again after a lost answer: send the first attempt once more, not a new one.
    // If the first post did land, the server answers a repeated operation id with that result, so
    // showing the package twice still takes only one. Look at every card, newest first, not just
    // the top one: a different code scanned in between pushes the failed card down, and a fresh id
    // then would take a second package if the first post had landed.
    for (const entry of entries) {
      if (!entry.canRetry || entry.raw !== raw) continue;
      const unanswered = retries.current.get(entry.operationId);
      if (unanswered !== undefined && isTake(unanswered)) {
        await post(unanswered);
        return;
      }
    }
    // The scan is recorded even though nothing changed, so the journal shows what was read.
    const attempt =
      target.kind === 'take'
        ? takeAttempt(target.row, raw, profile)
        : noteAttempt(raw, profile, target.productName);
    await post(attempt);
  }

  // Runs the held code once nothing is being sent and the pantry is here. It is an effect, not part
  // of the post, so that it sees the pantry and the cards as that post left them: a held code that
  // repeats a lost answer then still finds the first attempt, and a rescan cannot take two.
  const runHeldCode = useEffectEvent(() => {
    const raw = heldCode.current;
    if (raw === null || busy || snapshot === null) return;
    heldCode.current = null;
    setTurnedAway(false);
    void exclusive(() => takeFor(raw, 'keyboard'));
  });
  useEffect(() => runHeldCode(), [busy, snapshot]);

  const last = entries[0] ?? null;

  return {
    /** The card for the latest scan, or null before the first. */
    last,
    /** The cards before it, newest first. */
    earlier: entries.slice(1),
    /** True while something is being sent. */
    busy,

    /** True while a typed code was turned away because another is already waiting its turn. */
    turnedAway,

    /**
     * One package of this code comes off the pantry (or the card says why not). A typed code that
     * cannot run yet waits for its turn; a camera code is not held, the camera is paused instead.
     */
    scan: (raw: string, profile: ScanProfile): Promise<void> => {
      // `heldCode` is checked too, so a code that arrives in the moment between the post ending
      // and the held one starting cannot jump the queue.
      if (
        profile === 'keyboard' &&
        (busyRef.current || snapshot === null || heldCode.current !== null)
      ) {
        if (heldCode.current === null) heldCode.current = raw;
        else setTurnedAway(true);
        return Promise.resolve();
      }
      return exclusive(() => takeFor(raw, profile));
    },

    /** Undoes a card. A card already undone has nothing to undo. */
    undo: (operationId: string) =>
      exclusive(async () => {
        const entry = entries.find((candidate) => candidate.operationId === operationId);
        if (entry === undefined || !entry.canUndo) return;
        const scan = { raw: entry.raw, profile: entry.profile };
        const undone = plainCard(entry.operationId, scan, { kind: 'undone', title: 'Undone' });
        await post(undoAttempt(entry, undone));
      }),

    /**
     * The package was not used but thrown away: the use is undone and the same row is used again
     * as discarded. If the second step fails the first still stands, and Retry repeats only the
     * second.
     */
    throwAway: () =>
      exclusive(async () => {
        const entry = entries[0];
        if (entry?.kind !== 'took' || entry.row === null) return;
        const { row } = entry;

        // The card stays as it is while the use is undone, so nothing flickers in between.
        if (!(await post(undoAttempt(entry, entry)))) return;

        const operationId = crypto.randomUUID();
        const scan = { raw: entry.raw, profile: entry.profile };
        await post({
          command: {
            action: 'use',
            operationId,
            stockId: row.stock_id,
            quantity: 1,
            reason: 'discarded',
          },
          replaces: entry.operationId,
          succeeded: (after) =>
            plainCard(operationId, scan, {
              kind: 'threw_away',
              title: `Threw away 1: ${packageName(row)}`,
              detail: detailOf(row, leftIn(after, row.stock_id)),
              canUndo: true,
              row,
            }),
          failed: (code) => ({
            ...plainCard(operationId, scan, { kind: 'failed', title: PUT_BACK, canRetry: true }),
            detail: messageFor(code),
          }),
        });
      }),

    /** Another package of the same code. It may come from a different row than the last one. */
    oneMore: () =>
      exclusive(async () => {
        if (last?.kind !== 'took') return;
        await takeFor(last.raw, last.profile);
      }),

    /**
     * Sends a failed card's attempt again, with the same operation id. Without an id it is the
     * latest card; a failed card that has moved to "Earlier this visit" keeps its Retry too.
     */
    retry: (operationId?: string) =>
      exclusive(async () => {
        const attempt = retries.current.get(operationId ?? last?.operationId ?? '');
        if (attempt !== undefined) await post(attempt);
      }),
  };
}
