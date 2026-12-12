import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Command } from '../domain/commands';
import {
  addCommand,
  bestBefore,
  CHICKPEAS_BARCODE,
  consumeCommand,
  prd,
  stk,
  undoCommand,
  uuid,
} from '../domain/test-helpers';
import type { PantrySnapshot } from '../server/service';
import * as api from './api';
import { messageFor } from './messages';
import { snapshotFrom } from './test-snapshot';
import { PantryProvider, usePantry } from './usePantry';
import { useUseUp } from './useUseUp';

// Keep the real ApiError, replace only the two calls that would use the network.
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getPantry: vi.fn(),
  postOperation: vi.fn(),
}));

const getPantry = vi.mocked(api.getPantry);
const postOperation = vi.mocked(api.postOperation);

const OTHER_PRODUCT = '4006381333931';
const NOT_STOCKED = '028000033170';

const tomatoes = {
  newProduct: {
    name: 'Mutti crushed tomatoes',
    barcode: CHICKPEAS_BARCODE,
    netQuantity: 28,
    netUnit: 'oz',
  },
};

/** Two tomato tins with a best before date, in Kitchen Pantry (stock row stk(1)). */
const pantry = (extra: Command[] = []) =>
  snapshotFrom([
    addCommand(1, { product: tomatoes, quantity: 2, dates: [bestBefore('2027-06', 'month')] }),
    ...extra,
  ]);

const afterOneUse = () => pantry([consumeCommand(10, stk(1), 1)]);

/** Tomatoes (row 1) and pasta (row 2), so a second code is a real take of its own. */
const twoProducts = (extra: Command[] = []) =>
  snapshotFrom([
    addCommand(1, { product: tomatoes, quantity: 2, dates: [bestBefore('2027-06', 'month')] }),
    addCommand(2, {
      product: { newProduct: { name: 'Pasta', barcode: OTHER_PRODUCT } },
      quantity: 2,
    }),
    ...extra,
  ]);

beforeEach(() => {
  getPantry.mockReset().mockResolvedValue(pantry());
  postOperation.mockReset();
  let counter = 100;
  vi.stubGlobal('crypto', { randomUUID: () => uuid(++counter) });
});

/** Answers every post with this snapshot. */
function answerWith(snapshot: PantrySnapshot) {
  postOperation.mockImplementation((command) =>
    Promise.resolve({ operationId: command.operationId, replayed: false, snapshot }),
  );
}

function failWith(code: string) {
  return new api.ApiError(code, 'server text that must never be shown');
}

async function renderUseUp() {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PantryProvider>{children}</PantryProvider>
  );
  const view = renderHook(() => ({ use: useUseUp(), pantry: usePantry() }), { wrapper });
  await waitFor(() => expect(view.result.current.pantry.snapshot).not.toBeNull());
  return view;
}

function posted(index: number): Command {
  const call = postOperation.mock.calls[index];
  if (call === undefined) throw new Error(`postOperation call ${index} did not happen`);
  return call[0];
}

describe('useUseUp: taking one', () => {
  it('posts one use with the scan, applies the snapshot and shows the card', async () => {
    answerWith(afterOneUse());
    const { result } = await renderUseUp();

    await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));

    expect(postOperation).toHaveBeenCalledTimes(1);
    expect(posted(0)).toEqual({
      action: 'use',
      operationId: uuid(101),
      stockId: stk(1),
      quantity: 1,
      reason: 'used',
      scan: { raw: CHICKPEAS_BARCODE, profile: 'camera_builtin' },
    });
    expect(result.current.pantry.snapshot?.revision).toBe(2);
    expect(result.current.use.last).toMatchObject({
      operationId: uuid(101),
      kind: 'took',
      title: 'Took 1: Mutti crushed tomatoes, 28 oz',
      detail: '1 left · best before Jun 2027 · Kitchen Pantry',
      canUndo: true,
    });
    expect(result.current.use.earlier).toEqual([]);
  });

  it('says 0 left when it was the last one, and leaves the date out when there is none', async () => {
    getPantry.mockResolvedValue(
      snapshotFrom([addCommand(1, { product: tomatoes, quantity: 1, dates: [] })]),
    );
    answerWith(
      snapshotFrom([
        addCommand(1, { product: tomatoes, quantity: 1, dates: [] }),
        consumeCommand(10, stk(1), 1),
      ]),
    );
    const { result } = await renderUseUp();

    await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'keyboard'));

    expect(result.current.use.last?.detail).toBe('0 left · Kitchen Pantry');
  });

  it('ignores a second scan while a post is in flight', async () => {
    let finish: (value: Awaited<ReturnType<typeof api.postOperation>>) => void = () => undefined;
    postOperation.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { result } = await renderUseUp();

    act(() => {
      void result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin');
    });
    expect(result.current.use.busy).toBe(true);
    act(() => {
      void result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin');
    });
    expect(postOperation).toHaveBeenCalledTimes(1);

    await act(async () => {
      finish({ operationId: uuid(101), replayed: false, snapshot: afterOneUse() });
    });
    expect(result.current.use.busy).toBe(false);
  });

  it('runs chooseStock again for +1 more, on the fresh snapshot', async () => {
    // A second row of the same product, with a later date: it is only reached once row 1 is gone.
    const twoRows = (extra: Command[] = []) =>
      snapshotFrom([
        addCommand(1, { product: tomatoes, quantity: 1, dates: [bestBefore('2027-06', 'month')] }),
        addCommand(2, {
          product: { productId: prd(1) },
          quantity: 3,
          location: 'Basement',
          dates: [bestBefore('2028-01', 'month')],
        }),
        ...extra,
      ]);
    getPantry.mockResolvedValue(twoRows());
    const { result } = await renderUseUp();

    answerWith(twoRows([consumeCommand(10, stk(1), 1)]));
    await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));
    expect(result.current.use.last?.detail).toBe('0 left · best before Jun 2027 · Kitchen Pantry');

    answerWith(twoRows([consumeCommand(10, stk(1), 1), consumeCommand(11, stk(2), 1)]));
    await act(() => result.current.use.oneMore());

    expect(posted(1)).toMatchObject({
      action: 'use',
      stockId: stk(2),
      reason: 'used',
      scan: { raw: CHICKPEAS_BARCODE, profile: 'camera_builtin' },
    });
    expect(result.current.use.last?.detail).toBe('2 left · best before Jan 2028 · Basement');
    expect(result.current.use.earlier).toHaveLength(1);
  });
});

describe('useUseUp: codes that take nothing', () => {
  it('posts nothing for a code that is not a product code', async () => {
    const { result } = await renderUseUp();

    await act(() => result.current.use.scan('https://example.com/p/1', 'camera_builtin'));

    expect(postOperation).not.toHaveBeenCalled();
    expect(result.current.use.last).toMatchObject({
      kind: 'not_product',
      title: 'Not a product barcode. Nothing was changed.',
      canUndo: false,
    });
  });

  it('records a known product that is not in the pantry, by name', async () => {
    getPantry.mockResolvedValue(
      snapshotFrom([
        addCommand(1, { product: tomatoes, quantity: 1, dates: [] }),
        consumeCommand(2, stk(1), 1),
      ]),
    );
    answerWith(pantry());
    const { result } = await renderUseUp();

    await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_library'));

    expect(posted(0)).toEqual({
      action: 'note_scan',
      operationId: uuid(101),
      raw: CHICKPEAS_BARCODE,
      profile: 'camera_library',
    });
    expect(result.current.use.last).toMatchObject({
      kind: 'none',
      title: 'Not in the pantry: Mutti crushed tomatoes. Nothing was changed.',
      canUndo: false,
    });
  });

  it('shows the code when the product is not known', async () => {
    answerWith(pantry());
    const { result } = await renderUseUp();

    await act(() => result.current.use.scan(NOT_STOCKED, 'keyboard'));

    expect(posted(0)).toMatchObject({ action: 'note_scan', raw: NOT_STOCKED, profile: 'keyboard' });
    expect(result.current.use.last?.title).toBe(
      'Not in the pantry: 028000033170. Nothing was changed.',
    );
  });
});

describe('useUseUp: undo and throwing away', () => {
  it('undoes a card: posts undo for it, and the card reads Undone with no Undo', async () => {
    answerWith(afterOneUse());
    const { result } = await renderUseUp();
    await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));

    answerWith(pantry());
    await act(() => result.current.use.undo(uuid(101)));

    expect(posted(1)).toEqual(undoCommand(102, 101));
    expect(result.current.use.last).toMatchObject({
      operationId: uuid(101),
      kind: 'undone',
      title: 'Undone',
      canUndo: false,
    });
    expect(result.current.pantry.snapshot?.revision).toBe(1);
  });

  it('keeps the card and shows why when an undo fails, and the next try reuses its id', async () => {
    answerWith(afterOneUse());
    const { result } = await renderUseUp();
    await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));

    postOperation.mockRejectedValueOnce(failWith('network_error'));
    await act(() => result.current.use.undo(uuid(101)));
    expect(result.current.use.last).toMatchObject({
      kind: 'took',
      canUndo: true,
      error: messageFor('network_error'),
    });

    answerWith(pantry());
    await act(() => result.current.use.undo(uuid(101)));
    expect(posted(2).operationId).toBe(posted(1).operationId);
    expect(result.current.use.last).toMatchObject({ kind: 'undone', error: null });
  });

  it('throws away instead: undoes the use, then uses the same row as discarded, with no scan', async () => {
    answerWith(afterOneUse());
    const { result } = await renderUseUp();
    await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));

    answerWith(afterOneUse());
    await act(() => result.current.use.throwAway());

    expect(posted(1)).toEqual(undoCommand(102, 101));
    expect(posted(2)).toEqual({
      action: 'use',
      operationId: uuid(103),
      stockId: stk(1),
      quantity: 1,
      reason: 'discarded',
    });
    expect(result.current.use.earlier).toEqual([]);
    expect(result.current.use.last).toMatchObject({
      operationId: uuid(103),
      kind: 'threw_away',
      title: 'Threw away 1: Mutti crushed tomatoes, 28 oz',
      detail: '1 left · best before Jun 2027 · Kitchen Pantry',
      canUndo: true,
    });
  });

  it('puts it back when throwing away cannot be recorded, and Retry repeats only that post', async () => {
    answerWith(afterOneUse());
    const { result } = await renderUseUp();
    await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));

    postOperation
      .mockResolvedValueOnce({ operationId: uuid(102), replayed: false, snapshot: pantry() })
      .mockRejectedValueOnce(failWith('network_error'));
    await act(() => result.current.use.throwAway());

    expect(result.current.use.last).toMatchObject({
      kind: 'failed',
      title: 'Put back. Could not record it as thrown away.',
      canRetry: true,
    });

    answerWith(afterOneUse());
    await act(() => result.current.use.retry());

    // Three posts before Retry (use, undo, discard) and one after: the discard again, same id.
    expect(postOperation).toHaveBeenCalledTimes(4);
    expect(posted(3)).toEqual(posted(2));
    expect(result.current.use.last).toMatchObject({ kind: 'threw_away', operationId: uuid(103) });
    expect(result.current.use.earlier).toEqual([]);
  });
});

describe('useUseUp: failures', () => {
  it('shows the app message and refreshes when someone else took the last one', async () => {
    postOperation.mockRejectedValue(failWith('insufficient_stock'));
    const { result } = await renderUseUp();
    getPantry.mockClear();

    await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));

    expect(result.current.use.last).toMatchObject({
      kind: 'failed',
      title: messageFor('insufficient_stock'),
      canRetry: false,
    });
    expect(getPantry).toHaveBeenCalledTimes(1);
    const all = [result.current.use.last, ...result.current.use.earlier];
    expect(all.some((entry) => entry?.kind === 'took')).toBe(false);
  });

  it('offers Retry after a network error, and Retry sends the same operation id', async () => {
    postOperation.mockRejectedValueOnce(failWith('network_error'));
    const { result } = await renderUseUp();

    await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));
    expect(result.current.use.last).toMatchObject({
      kind: 'failed',
      title: messageFor('network_error'),
      canRetry: true,
    });

    answerWith(afterOneUse());
    await act(() => result.current.use.retry());

    expect(postOperation).toHaveBeenCalledTimes(2);
    expect(posted(1)).toEqual(posted(0));
    expect(result.current.use.last).toMatchObject({ kind: 'took', operationId: uuid(101) });
    expect(result.current.use.earlier).toEqual([]);
  });

  it('sends the same operation id when the same code is shown again after a lost answer', async () => {
    // The first post may have landed. A fresh id would take a second package for one showing.
    postOperation.mockRejectedValueOnce(failWith('network_error'));
    const { result } = await renderUseUp();
    await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));

    answerWith(afterOneUse());
    await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));

    expect(postOperation).toHaveBeenCalledTimes(2);
    expect(posted(1)).toEqual(posted(0));
    expect(result.current.use.last).toMatchObject({ kind: 'took', operationId: uuid(101) });
    expect(result.current.use.earlier).toEqual([]);
  });

  it("keeps Retry on a failed card that has moved down, and it sends that card's own command", async () => {
    postOperation.mockRejectedValueOnce(failWith('network_error'));
    const { result } = await renderUseUp();
    await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));

    // A different code goes on as usual and pushes the failed card into the earlier list.
    answerWith(pantry());
    await act(() => result.current.use.scan(NOT_STOCKED, 'camera_builtin'));
    expect(posted(1)).toMatchObject({ action: 'note_scan', operationId: uuid(102) });
    expect(result.current.use.earlier).toHaveLength(1);
    expect(result.current.use.earlier[0]).toMatchObject({ kind: 'failed', canRetry: true });

    answerWith(afterOneUse());
    await act(() => result.current.use.retry(uuid(101)));

    expect(postOperation).toHaveBeenCalledTimes(3);
    expect(posted(2)).toEqual(posted(0));
    expect(result.current.use.last).toMatchObject({ kind: 'none', operationId: uuid(102) });
    expect(result.current.use.earlier[0]).toMatchObject({ kind: 'took', operationId: uuid(101) });
  });

  describe('a lost answer for package A, then package B, then A again', () => {
    // B is a real take whose card goes on top of A's failed card.
    async function lostThenOther() {
      getPantry.mockResolvedValue(twoProducts());
      postOperation.mockRejectedValueOnce(failWith('network_error'));
      const view = await renderUseUp();
      await act(() => view.result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));

      answerWith(twoProducts([consumeCommand(10, stk(2), 1)]));
      await act(() => view.result.current.use.scan(OTHER_PRODUCT, 'camera_builtin'));
      expect(view.result.current.use.last).toMatchObject({ kind: 'took', operationId: uuid(102) });
      expect(view.result.current.use.earlier[0]).toMatchObject({ kind: 'failed', canRetry: true });
      return view;
    }

    it("sends A's first attempt again, not a new take, although B's card is on top", async () => {
      // A's first post may have landed. A fresh id here would take a second package for one showing.
      const { result } = await lostThenOther();

      answerWith(twoProducts([consumeCommand(10, stk(1), 1)]));
      await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));

      expect(postOperation).toHaveBeenCalledTimes(3);
      expect(posted(2)).toEqual(posted(0));
      // The earlier card is the one that changes; B's card stays on top.
      expect(result.current.use.last).toMatchObject({ kind: 'took', operationId: uuid(102) });
      expect(result.current.use.earlier).toHaveLength(1);
      expect(result.current.use.earlier[0]).toMatchObject({ kind: 'took', operationId: uuid(101) });
    });

    it('takes a genuine second package of A once the retried attempt has worked', async () => {
      const { result } = await lostThenOther();
      answerWith(twoProducts([consumeCommand(10, stk(1), 1)]));
      await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));

      await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));

      expect(postOperation).toHaveBeenCalledTimes(4);
      expect(posted(3)).toMatchObject({
        action: 'use',
        stockId: stk(1),
        scan: { raw: CHICKPEAS_BARCODE },
      });
      expect(posted(3).operationId).not.toBe(posted(0).operationId);
      expect(result.current.use.last).toMatchObject({ kind: 'took', operationId: uuid(103) });
    });
  });

  it('treats the same code as a new scan after a failure that is not a lost answer', async () => {
    postOperation.mockRejectedValueOnce(failWith('insufficient_stock'));
    const { result } = await renderUseUp();
    await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));
    expect(result.current.use.last).toMatchObject({ kind: 'failed', canRetry: false });

    answerWith(afterOneUse());
    await act(() => result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin'));

    expect(postOperation).toHaveBeenCalledTimes(2);
    expect(posted(1).operationId).toBe(uuid(102));
    expect(result.current.use.last).toMatchObject({ kind: 'took', operationId: uuid(102) });
  });

  it('ignores a scan until the pantry has loaded', async () => {
    getPantry.mockReturnValue(new Promise(() => undefined));
    const wrapper = ({ children }: { children: ReactNode }) => (
      <PantryProvider>{children}</PantryProvider>
    );
    const { result } = renderHook(() => useUseUp(), { wrapper });

    await act(() => result.current.scan(OTHER_PRODUCT, 'keyboard'));

    expect(postOperation).not.toHaveBeenCalled();
    expect(result.current.last).toBeNull();
  });
});

describe('useUseUp: a typed code that arrives at a busy moment (F34)', () => {
  type Answer = Awaited<ReturnType<typeof api.postOperation>>;

  /** The first post waits until the test answers or fails it; later ones answer at once. */
  function holdFirstPost() {
    let answer: (value: Answer) => void = () => undefined;
    let fail: (error: unknown) => void = () => undefined;
    postOperation.mockReset().mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          answer = resolve;
          fail = reject;
        }),
    );
    return {
      answer: (snapshot: PantrySnapshot) =>
        act(async () => {
          answer({ operationId: uuid(101), replayed: false, snapshot });
        }),
      fail: (code: string) =>
        act(async () => {
          fail(failWith(code));
        }),
    };
  }

  it('posts a keyboard code that came during a post once it is done, with a card of its own', async () => {
    getPantry.mockResolvedValue(twoProducts());
    const first = holdFirstPost();
    const { result } = await renderUseUp();

    act(() => {
      void result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin');
    });
    act(() => {
      void result.current.use.scan(OTHER_PRODUCT, 'keyboard');
    });
    expect(postOperation).toHaveBeenCalledTimes(1);
    expect(result.current.use.turnedAway).toBe(false);

    answerWith(twoProducts([consumeCommand(10, stk(1), 1), consumeCommand(11, stk(2), 1)]));
    await first.answer(twoProducts([consumeCommand(10, stk(1), 1)]));

    await waitFor(() => expect(postOperation).toHaveBeenCalledTimes(2));
    expect(posted(1)).toMatchObject({
      action: 'use',
      stockId: stk(2),
      scan: { raw: OTHER_PRODUCT, profile: 'keyboard' },
    });
    await waitFor(() => expect(result.current.use.last?.operationId).toBe(uuid(102)));
    expect(result.current.use.last).toMatchObject({ kind: 'took', title: 'Took 1: Pasta' });
    expect(result.current.use.earlier).toHaveLength(1);
    expect(result.current.use.earlier[0]).toMatchObject({ kind: 'took', operationId: uuid(101) });
    expect(result.current.use.busy).toBe(false);
  });

  it('takes a keyboard code that came before the pantry loaded, once it has', async () => {
    let load: (snapshot: PantrySnapshot) => void = () => undefined;
    getPantry.mockReturnValue(new Promise((resolve) => (load = resolve)));
    answerWith(afterOneUse());
    const wrapper = ({ children }: { children: ReactNode }) => (
      <PantryProvider>{children}</PantryProvider>
    );
    const { result } = renderHook(() => useUseUp(), { wrapper });

    await act(() => result.current.scan(CHICKPEAS_BARCODE, 'keyboard'));
    expect(postOperation).not.toHaveBeenCalled();
    expect(result.current.turnedAway).toBe(false);

    await act(async () => load(pantry()));

    await waitFor(() => expect(postOperation).toHaveBeenCalledTimes(1));
    expect(posted(0)).toMatchObject({
      action: 'use',
      stockId: stk(1),
      scan: { raw: CHICKPEAS_BARCODE, profile: 'keyboard' },
    });
    await waitFor(() => expect(result.current.last).toMatchObject({ kind: 'took' }));
  });

  it('holds one code only: a second one says so and is not posted, and the first still is', async () => {
    getPantry.mockResolvedValue(twoProducts());
    const first = holdFirstPost();
    const { result } = await renderUseUp();

    act(() => {
      void result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin');
    });
    act(() => {
      void result.current.use.scan(OTHER_PRODUCT, 'keyboard');
    });
    act(() => {
      void result.current.use.scan(NOT_STOCKED, 'keyboard');
    });
    expect(result.current.use.turnedAway).toBe(true);
    expect(postOperation).toHaveBeenCalledTimes(1);

    answerWith(twoProducts([consumeCommand(10, stk(1), 1), consumeCommand(11, stk(2), 1)]));
    await first.answer(twoProducts([consumeCommand(10, stk(1), 1)]));

    await waitFor(() => expect(postOperation).toHaveBeenCalledTimes(2));
    expect(posted(1)).toMatchObject({ scan: { raw: OTHER_PRODUCT, profile: 'keyboard' } });
    await waitFor(() => expect(result.current.use.turnedAway).toBe(false));
    expect(postOperation).toHaveBeenCalledTimes(2);
  });

  it('sends the first attempt again when the held code is the one whose answer was lost', async () => {
    // The first post may have landed; a held copy of the same code must not take a second package.
    const first = holdFirstPost();
    const { result } = await renderUseUp();

    act(() => {
      void result.current.use.scan(CHICKPEAS_BARCODE, 'keyboard');
    });
    act(() => {
      void result.current.use.scan(CHICKPEAS_BARCODE, 'keyboard');
    });
    answerWith(afterOneUse());
    await first.fail('network_error');

    await waitFor(() => expect(postOperation).toHaveBeenCalledTimes(2));
    expect(posted(1)).toEqual(posted(0));
    await waitFor(() =>
      expect(result.current.use.last).toMatchObject({ kind: 'took', operationId: uuid(101) }),
    );
    expect(result.current.use.earlier).toEqual([]);
  });

  it('does not hold a camera code that comes during a post', async () => {
    getPantry.mockResolvedValue(twoProducts());
    const first = holdFirstPost();
    const { result } = await renderUseUp();

    act(() => {
      void result.current.use.scan(CHICKPEAS_BARCODE, 'camera_builtin');
    });
    act(() => {
      void result.current.use.scan(OTHER_PRODUCT, 'camera_library');
    });
    answerWith(twoProducts([consumeCommand(10, stk(1), 1)]));
    await first.answer(twoProducts([consumeCommand(10, stk(1), 1)]));

    expect(postOperation).toHaveBeenCalledTimes(1);
    expect(result.current.use.turnedAway).toBe(false);
  });
});
