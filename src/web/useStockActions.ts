// The actions on the stock page: use / remove, recount, change the type, attach a barcode and undo. The page itself
// only draws them.
//
// The same two rules as the add-groceries page keep a shaky connection from doing damage:
//  - an action has ONE operation id, used for every attempt until it succeeds, so a retry after
//    a timeout can never use, count or undo something twice (the server answers a repeat with the
//    first result). The next action gets a new id. The one exception: when the server says it
//    already used that id, the pantry is refreshed and the next attempt starts fresh;
//  - nothing is sent while another send is still running. The ref is set before the first
//    `await`, because state would only change on the next render, after a quick second click.

import { useRef, useState } from 'react';
import {
  AttachScanCommandSchema,
  ClearCategoryCommandSchema,
  RecountCommandSchema,
  SetCategoryCommandSchema,
  UndoCommandSchema,
  UseCommandSchema,
  type Command,
} from '../domain/commands';
import { NOTICE_SAVING } from './addEntry';
import { ApiError, postOperation } from './api';
import { isUncertainFailure, messageFor } from './messages';
import { usePantry } from './usePantry';

export type UseReason = Extract<Command, { action: 'use' }>['reason'];

/** Which part of the page a failed send belongs to, so its message appears there. */
export type ActionName = 'use' | 'recount' | 'type' | 'attach' | 'undo';

const USED_WORDS: Record<UseReason, string> = {
  used: 'Used',
  discarded: 'Discarded',
  donated: 'Donated',
};

/** A whole number written with digits only. Anything else becomes NaN, which the schema rejects. */
function wholeNumber(text: string): number {
  return /^\d+$/.test(text.trim()) ? Number(text) : Number.NaN;
}

const errorCodeOf = (error: unknown) =>
  error instanceof ApiError ? error.code : 'unexpected_response';

export function useStockActions(stockId: string, count: number) {
  const { apply, refresh } = usePantry();

  const [quantity, setQuantityText] = useState('1');
  const [reason, setReason] = useState<UseReason>('used');
  const [counted, setCountedText] = useState('');
  const [quantityError, setQuantityError] = useState<string | undefined>();
  const [countedError, setCountedError] = useState<string | undefined>();
  const [typeError, setTypeError] = useState<string | undefined>();
  const [failure, setFailure] = useState<{ action: ActionName; message: string } | null>(null);
  const [confirmation, setConfirmation] = useState('');
  const [saving, setSaving] = useState(false);

  const sendingRef = useRef(false);
  // The operation id of each action that has been tried and has not succeeded yet.
  const operationIds = useRef(new Map<string, string>());

  const setQuantity = (text: string) => {
    setQuantityText(text);
    setQuantityError(undefined);
  };
  const setCounted = (text: string) => {
    setCountedText(text);
    setCountedError(undefined);
  };

  /**
   * Sends one command. `retryKey` names the action, so a retry finds its operation id again.
   * `onSaved` clears the inputs and returns the line to confirm with.
   */
  async function send(
    action: ActionName,
    retryKey: string,
    build: (operationId: string) => Command,
    onSaved: () => string,
  ) {
    if (sendingRef.current) {
      // Only a scanner can get here, because the buttons are disabled while sending.
      if (action === 'attach') setConfirmation(NOTICE_SAVING);
      return;
    }
    sendingRef.current = true;
    setSaving(true);
    setFailure(null);
    setConfirmation('');

    const operationId = operationIds.current.get(retryKey) ?? crypto.randomUUID();
    operationIds.current.set(retryKey, operationId);
    try {
      const result = await postOperation(build(operationId));
      operationIds.current.delete(retryKey);
      apply(result.snapshot);
      setFailure(null);
      setConfirmation(onSaved());
    } catch (error) {
      // The inputs stay as they are, and so does the operation id, for the next try.
      const code = errorCodeOf(error);
      setFailure({ action, message: messageFor(code) });
      if (isUncertainFailure(code)) {
        // The change may have been saved, so show the person the truth.
        void refresh();
        // The server already knows this id. Retrying with it would only fail again, and the
        // refreshed pantry now shows what happened, so the next attempt is a new operation.
        if (code === 'operation_id_reused') operationIds.current.delete(retryKey);
      }
    } finally {
      sendingRef.current = false;
      setSaving(false);
    }
  }

  async function use() {
    // The operation id is added when sending, so the schema checks everything else here.
    const parsed = UseCommandSchema.omit({ operationId: true }).safeParse({
      action: 'use',
      stockId,
      quantity: wholeNumber(quantity),
      reason,
    });
    if (!parsed.success) {
      setQuantityError(parsed.error.issues[0]?.message);
      return;
    }
    // The server would refuse this too, but the person can fix it without sending anything.
    if (parsed.data.quantity > count) {
      setQuantityError(`There are only ${count} in stock`);
      return;
    }
    const { data } = parsed;
    await send(
      'use',
      'use',
      (operationId) => ({ ...data, operationId }),
      () => {
        setQuantity('1');
        return `${USED_WORDS[data.reason]} ${data.quantity}`;
      },
    );
  }

  async function recount() {
    const parsed = RecountCommandSchema.omit({ operationId: true }).safeParse({
      action: 'recount',
      stockId,
      countedQuantity: wholeNumber(counted),
    });
    if (!parsed.success) {
      setCountedError(parsed.error.issues[0]?.message);
      return;
    }
    const { data } = parsed;
    await send(
      'recount',
      'recount',
      (operationId) => ({ ...data, operationId }),
      () => {
        setCounted('');
        return 'Recounted';
      },
    );
  }

  /** Saves the type a person chose. Whoever set it before, a person's choice wins. */
  async function saveType(productId: string, category: string) {
    const parsed = SetCategoryCommandSchema.omit({ operationId: true }).safeParse({
      action: 'set_category',
      productId,
      category,
      source: 'household_action',
    });
    if (!parsed.success) {
      // An empty new type lands here: nothing is sent.
      setTypeError(parsed.error.issues[0]?.message);
      return;
    }
    setTypeError(undefined);
    const { data } = parsed;
    // The type is part of the retry key: the same type retried keeps its id, but a different
    // type is a different operation.
    await send(
      'type',
      `type:${productId}:${data.category}`,
      (operationId) => ({ ...data, operationId }),
      () => 'Type saved',
    );
  }

  /** Empties the product's type, even one a person chose, so Claude sorts it afresh. */
  async function sortAgain(productId: string) {
    const parsed = ClearCategoryCommandSchema.omit({ operationId: true }).safeParse({
      action: 'clear_category',
      target: { productId },
    });
    if (!parsed.success) {
      setFailure({ action: 'type', message: messageFor('invalid_request') });
      return;
    }
    const { data } = parsed;
    await send(
      'type',
      `sort-again:${productId}`,
      (operationId) => ({ ...data, operationId }),
      () => 'Claude will sort it again',
    );
  }

  /** `raw` is exactly what the scanner typed: scanned text is data, never trimmed or cleaned. */
  async function attach(raw: string) {
    const parsed = AttachScanCommandSchema.omit({ operationId: true }).safeParse({
      action: 'attach_scan',
      stockId,
      raw,
    });
    if (!parsed.success) {
      setFailure({ action: 'attach', message: parsed.error.issues[0]?.message ?? '' });
      return;
    }
    const { data } = parsed;
    await send(
      'attach',
      'attach',
      (operationId) => ({ ...data, operationId }),
      () => 'Barcode attached',
    );
  }

  /** Undoes the movement made by the operation `targetOperationId`. */
  async function undo(targetOperationId: string) {
    const parsed = UndoCommandSchema.omit({ operationId: true }).safeParse({
      action: 'undo',
      targetOperationId,
    });
    if (!parsed.success) {
      setFailure({ action: 'undo', message: messageFor('invalid_request') });
      return;
    }
    const { data } = parsed;
    // One retry key per target: a failed undo of one entry must not share an id with another.
    await send(
      'undo',
      `undo:${targetOperationId}`,
      (operationId) => ({ ...data, operationId }),
      () => 'Undone',
    );
  }

  return {
    quantity,
    setQuantity,
    reason,
    setReason,
    counted,
    setCounted,
    quantityError,
    countedError,
    typeError,
    clearTypeError: () => setTypeError(undefined),
    failure,
    confirmation,
    saving,
    use,
    recount,
    saveType,
    sortAgain,
    attach,
    undo,
  };
}
