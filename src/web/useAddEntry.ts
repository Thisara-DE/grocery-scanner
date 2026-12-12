// The state and actions behind the add-groceries page: the item being entered, scanning,
// saving and undoing. The page itself only draws it.
//
// Two rules keep a shaky connection from doing damage:
//  - an item has ONE operation id, used for every attempt to save it, so a retry after a timeout
//    can never add it twice (the server answers a repeat with the first result);
//  - a button that sends something ignores a second click until the first send has finished.

import { useMemo, useRef, useState } from 'react';
import type { ScanProfile } from '../domain/commands';
import type { LookupResult } from '../server/lookup';
import { ApiError, lookupBarcode, postOperation } from './api';
import {
  addScan,
  checkEntry,
  NOTICE_BUSY,
  NOTICE_SAVING,
  savedMessage,
  startEntry,
  startManualEntry,
  type AddMode,
  type EntryDraft,
} from './addEntry';
import { isUncertainFailure, messageFor } from './messages';
import { usePantry } from './usePantry';

/** What the last save or undo left behind, for the line under the form. */
type Outcome = { type: 'saved'; message: string; operationId: string } | { type: 'undone' } | null;

const errorCodeOf = (error: unknown) =>
  error instanceof ApiError ? error.code : 'unexpected_response';

export function useAddEntry() {
  const { apply, refresh } = usePantry();

  // Kept from one item to the next.
  const [mode, setMode] = useState<AddMode>('purchase');
  const [location, setLocation] = useState('');

  const [entry, setEntry] = useState<EntryDraft | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  // Messages for the form only appear once the person has tried to confirm.
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);

  // Refs answer "is one already running?" right away; state would only change on the next render.
  const lookingRef = useRef(false);
  const savingRef = useRef(false);
  const undoingRef = useRef(false);
  const undoIdRef = useRef<string | null>(null);
  const barcodeRef = useRef<HTMLInputElement>(null);

  // Worked out on every render, so a message goes away as soon as its problem is fixed.
  const errors = useMemo(() => {
    if (entry === null || !attempted) return null;
    const checked = checkEntry(entry, mode, location);
    return checked.ok ? null : checked.errors;
  }, [entry, attempted, mode, location]);

  const focusBarcode = () => barcodeRef.current?.focus();

  /** Changes some fields of the open item. */
  const edit = (changes: Partial<EntryDraft>) =>
    setEntry((current) => (current === null ? current : { ...current, ...changes }));

  /** `profile` says which reader made the scan; the typed field and a scanner are 'keyboard'. */
  async function scan(raw: string, profile: ScanProfile = 'keyboard') {
    if (lookingRef.current) {
      setNotice(NOTICE_BUSY);
      return;
    }
    // A code scanned during a save would be attached to an item that is about to be cleared.
    if (savingRef.current) {
      setNotice(NOTICE_SAVING);
      return;
    }
    setNotice(null);

    if (entry !== null) {
      // The item is already open: more codes are only filed under it, nothing is looked up.
      const next = addScan(entry, raw, profile);
      setEntry(next.entry);
      setNotice(next.notice);
      return;
    }

    lookingRef.current = true;
    setLooking(true);
    let result: LookupResult | null = null;
    let errorCode: string | undefined;
    try {
      result = await lookupBarcode(raw);
    } catch (error) {
      errorCode = errorCodeOf(error);
    }
    lookingRef.current = false;
    setLooking(false);

    setAttempted(false);
    setSaveError(null);
    setEntry(startEntry({ operationId: crypto.randomUUID(), raw, result, errorCode, profile }));
  }

  async function confirm() {
    if (entry === null || savingRef.current) return;
    setAttempted(true);
    const checked = checkEntry(entry, mode, location);
    if (!checked.ok) {
      // So the next scan lands in the barcode field, not on the button that was just pressed.
      focusBarcode();
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      const result = await postOperation(checked.command);
      apply(result.snapshot);
      undoIdRef.current = null;
      setUndoError(null);
      setOutcome({
        type: 'saved',
        message: savedMessage(entry, checked.command),
        operationId: entry.operationId,
      });
      // Mode and location stay for the next item; everything else starts again.
      setEntry(null);
      setAttempted(false);
      setNotice(null);
      focusBarcode();
    } catch (error) {
      // The form keeps everything, and so does the operation id, for the next try (it is the
      // same item). If the save may have gone through, load the pantry again so the person can
      // see the item and press Clear instead of adding it a second time.
      const code = errorCodeOf(error);
      setSaveError(messageFor(code));
      if (isUncertainFailure(code)) void refresh();
      focusBarcode();
    } finally {
      savingRef.current = false;
      setSaving(false);
      setNotice((current) => (current === NOTICE_SAVING ? null : current));
    }
  }

  async function undo() {
    if (outcome?.type !== 'saved' || undoingRef.current) return;
    undoingRef.current = true;
    setUndoing(true);
    setUndoError(null);
    // One id for this undo, reused if it has to be tried again.
    const operationId = (undoIdRef.current ??= crypto.randomUUID());
    try {
      const result = await postOperation({
        action: 'undo',
        operationId,
        targetOperationId: outcome.operationId,
      });
      apply(result.snapshot);
      undoIdRef.current = null;
      setOutcome({ type: 'undone' });
    } catch (error) {
      setUndoError(messageFor(errorCodeOf(error)));
    } finally {
      undoingRef.current = false;
      setUndoing(false);
      focusBarcode();
    }
  }

  /** Opens an item with empty product fields, for something with no barcode to scan. */
  function startManual() {
    if (entry !== null || lookingRef.current) return;
    setAttempted(false);
    setSaveError(null);
    setNotice(null);
    setEntry(startManualEntry(crypto.randomUUID()));
  }

  function clearItem() {
    setEntry(null);
    setAttempted(false);
    setSaveError(null);
    setNotice(null);
    focusBarcode();
  }

  return {
    mode,
    setMode,
    location,
    setLocation,
    entry,
    edit,
    notice,
    looking,
    errors,
    saving,
    saveError,
    outcome,
    undoing,
    undoError,
    barcodeRef,
    scan,
    confirm,
    undo,
    startManual,
    clearItem,
  };
}
