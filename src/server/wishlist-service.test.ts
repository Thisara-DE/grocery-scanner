import { describe, expect, it, vi } from 'vitest';
import { EMPTY_WISHLIST, WishRuleError, type Wishlist } from '../domain/wishlist';
import { WishlistUnavailableError, WishlistService } from './wishlist-service';
import { MemoryWishlistStore, WishlistUnreadableError, type WishlistStore } from './wishlist-store';

const NOW = '2026-12-10T12:00:00.000Z';
const clock = () => new Date(NOW);

function setup(store: WishlistStore = new MemoryWishlistStore()) {
  const lines: string[] = [];
  let next = 0;
  const service = new WishlistService(
    store,
    clock,
    () => `wsh_${++next}`,
    (line) => lines.push(line),
  );
  return { service, store, lines };
}

/** A store that records every save, and can be told to fail or to start in a given state. */
class ScriptedStore implements WishlistStore {
  saved: Wishlist[] = [];
  failNext = false;
  /** When set, the next save waits until `release` is called. */
  holdNext = false;
  release: (() => void) | null = null;
  loadError: Error | null = null;
  loaded: { list: Wishlist; startedAgain: boolean } = {
    list: EMPTY_WISHLIST,
    startedAgain: false,
  };

  load(): Promise<{ list: Wishlist; startedAgain: boolean }> {
    return this.loadError ? Promise.reject(this.loadError) : Promise.resolve(this.loaded);
  }

  async save(list: Wishlist): Promise<void> {
    if (this.holdNext) {
      this.holdNext = false;
      await new Promise<void>((resolve) => (this.release = resolve));
    }
    if (this.failNext) {
      this.failNext = false;
      throw new Error('disk full');
    }
    this.saved.push(structuredClone(list));
  }
}

async function ready(store: WishlistStore = new MemoryWishlistStore()) {
  const made = setup(store);
  await made.service.init();
  return made;
}

describe('WishlistService.add', () => {
  it('add saves, then shows in snapshot', async () => {
    const store = new ScriptedStore();
    const { service } = await ready(store);

    const list = await service.add('  Greek   yogurt ');

    expect(list.wishes).toEqual([
      { id: 'wsh_1', text: 'Greek yogurt', addedAt: NOW, answer: null },
    ]);
    expect(store.saved).toHaveLength(1);
    expect(store.saved[0]?.wishes[0]?.text).toBe('Greek yogurt');
    expect(service.snapshot()).toEqual({ available: true, list });
  });

  it('a failed save changes nothing', async () => {
    const store = new ScriptedStore();
    const { service } = await ready(store);
    await service.add('Hummus');
    const before = service.snapshot();

    store.failNext = true;
    await expect(service.add('Baguette')).rejects.toThrow('disk full');

    expect(service.snapshot()).toEqual(before);
    // The change behind it still works.
    await service.add('Baguette');
    expect(service.snapshot().list.wishes.map((wish) => wish.text)).toEqual(['Hummus', 'Baguette']);
  });

  it('two adds of the same text at once: one is kept, one throws duplicate_wish', async () => {
    const { service } = await ready();

    const results = await Promise.allSettled([service.add('Hummus'), service.add('hummus')]);

    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    const rejected = results[1] as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(WishRuleError);
    expect((rejected.reason as WishRuleError).code).toBe('duplicate_wish');
    expect(service.snapshot().list.wishes).toHaveLength(1);
  });
});

describe('WishlistService.remove and dismissNotice', () => {
  it('remove takes a wish off the list; an unknown wish is a rule error', async () => {
    const { service } = await ready();
    const list = await service.add('Hummus');
    const wishId = list.wishes[0]?.id ?? '';

    expect((await service.remove(wishId)).wishes).toEqual([]);
    await expect(service.remove(wishId)).rejects.toMatchObject({ code: 'unknown_wish' });
  });
});

describe('an unreadable store', () => {
  it('makes the service unavailable: add, remove and dismissNotice reject with WishlistUnavailableError and save is never called', async () => {
    const store = new ScriptedStore();
    store.loadError = new WishlistUnreadableError('EISDIR');
    const { service, lines } = setup(store);

    await expect(service.init()).resolves.toBeUndefined();

    expect(service.snapshot()).toEqual({ available: false, list: EMPTY_WISHLIST });
    await expect(service.add('Hummus')).rejects.toBeInstanceOf(WishlistUnavailableError);
    await expect(service.remove('wsh_1')).rejects.toBeInstanceOf(WishlistUnavailableError);
    await expect(service.dismissNotice()).rejects.toBeInstanceOf(WishlistUnavailableError);
    // The checker's two calls resolve and do nothing.
    await expect(
      service.recordAnswers('ad_1', [{ wishId: 'wsh_1', itemIds: ['itm_1'] }], ['wsh_1']),
    ).resolves.toBeUndefined();
    await expect(service.recordGaveUp('ad_1')).resolves.toBeUndefined();

    expect(store.saved).toEqual([]);
    expect(lines).toEqual(['The wishlist could not be loaded (EISDIR). It is left untouched.']);
  });

  it('a newer-version file is left untouched the same way', async () => {
    const store = new ScriptedStore();
    store.loadError = new WishlistUnreadableError('newer_version');
    const { service, lines } = setup(store);
    await service.init();

    await expect(service.add('Hummus')).rejects.toBeInstanceOf(WishlistUnavailableError);

    expect(store.saved).toEqual([]);
    expect(lines[0]).toBe(
      'The wishlist could not be loaded (newer_version). It is left untouched.',
    );
  });

  it('any other load failure also leaves the file untouched', async () => {
    const store = new ScriptedStore();
    store.loadError = new TypeError('boom');
    const { service, lines } = setup(store);
    await service.init();

    await expect(service.add('Hummus')).rejects.toBeInstanceOf(WishlistUnavailableError);

    expect(store.saved).toEqual([]);
    expect(lines).toEqual(['The wishlist could not be loaded (TypeError). It is left untouched.']);
  });

  it('no change is accepted before init has loaded the file', async () => {
    const store = new ScriptedStore();
    const { service } = setup(store);

    await expect(service.add('Hummus')).rejects.toBeInstanceOf(WishlistUnavailableError);

    expect(store.saved).toEqual([]);
  });

  it('recordAnswers on an unavailable service resolves and saves nothing', async () => {
    const store = new ScriptedStore();
    store.loadError = new WishlistUnreadableError('EACCES');
    const { service } = setup(store);
    await service.init();
    let calls = 0;
    service.onChanged(() => (calls += 1));

    await service.recordAnswers('ad_1', [], ['wsh_1']);

    expect(store.saved).toEqual([]);
    expect(calls).toBe(0);
  });
});

describe('a set-aside file', () => {
  it('is saved at once with startedAgainAt set', async () => {
    const store = new ScriptedStore();
    store.loaded = { list: EMPTY_WISHLIST, startedAgain: true };
    const { service } = await ready(store);

    expect(store.saved).toEqual([{ wishes: [], startedAgainAt: NOW, gaveUpAdId: '' }]);
    expect(service.snapshot()).toEqual({
      available: true,
      list: { wishes: [], startedAgainAt: NOW, gaveUpAdId: '' },
    });
  });

  it('dismissNotice clears it', async () => {
    const store = new ScriptedStore();
    store.loaded = { list: EMPTY_WISHLIST, startedAgain: true };
    const { service } = await ready(store);

    const list = await service.dismissNotice();

    expect(list.startedAgainAt).toBe('');
    expect(store.saved.at(-1)?.startedAgainAt).toBe('');
    expect(service.snapshot().list.startedAgainAt).toBe('');
  });

  it('an add made while the notice is being saved keeps both the wish and the notice', async () => {
    const store = new ScriptedStore();
    store.loaded = { list: EMPTY_WISHLIST, startedAgain: true };
    store.holdNext = true;
    const { service } = setup(store);

    const initializing = service.init();
    await vi.waitFor(() => expect(store.release).not.toBeNull());
    const adding = service.add('Hummus');
    store.release?.();
    await initializing;
    await adding;

    const expected = {
      wishes: [{ id: 'wsh_1', text: 'Hummus', addedAt: NOW, answer: null }],
      startedAgainAt: NOW,
      gaveUpAdId: '',
    };
    expect(service.snapshot()).toEqual({ available: true, list: expected });
    expect(store.saved.at(-1)).toEqual(expected);
  });

  it('keeps the notice in memory if that first save fails, and never rejects', async () => {
    const store = new ScriptedStore();
    store.loaded = { list: EMPTY_WISHLIST, startedAgain: true };
    store.failNext = true;
    const { service, lines } = setup(store);

    await expect(service.init()).resolves.toBeUndefined();

    expect(service.snapshot().list.startedAgainAt).toBe(NOW);
    expect(lines).toEqual(['The wishlist notice could not be saved (Error).']);
  });
});

describe('WishlistService.recordAnswers and recordGaveUp', () => {
  it('recordAnswers stores the answer for each checked wish', async () => {
    const { service } = await ready();
    const list = await service.add('Hummus');
    const wishId = list.wishes[0]?.id ?? '';

    await service.recordAnswers('ad_1', [{ wishId, itemIds: ['itm_1'] }], [wishId]);

    expect(service.snapshot().list.wishes[0]?.answer).toEqual({
      adId: 'ad_1',
      itemIds: ['itm_1'],
      checkedAt: NOW,
    });
  });

  it('a wish removed during the check is not brought back', async () => {
    const { service } = await ready();
    await service.add('Hummus');
    await service.add('Baguette');
    await service.remove('wsh_1');

    await service.recordAnswers(
      'ad_1',
      [
        { wishId: 'wsh_1', itemIds: ['itm_1'] },
        { wishId: 'wsh_2', itemIds: ['itm_2'] },
      ],
      ['wsh_1', 'wsh_2'],
    );

    const wishes = service.snapshot().list.wishes;
    expect(wishes.map((wish) => wish.id)).toEqual(['wsh_2']);
    expect(wishes[0]?.answer?.itemIds).toEqual(['itm_2']);
  });

  it('recordGaveUp stores the ad id', async () => {
    const { service } = await ready();

    await service.recordGaveUp('ad_1');

    expect(service.snapshot().list.gaveUpAdId).toBe('ad_1');
  });
});

describe('WishlistService.onChanged', () => {
  it('fires after add, remove, recordAnswers', async () => {
    const { service } = await ready();
    const seen: string[][] = [];
    service.onChanged((list) => seen.push(list.wishes.map((wish) => wish.text)));

    const list = await service.add('Hummus');
    await service.recordAnswers('ad_1', [], [list.wishes[0]?.id ?? '']);
    await service.remove(list.wishes[0]?.id ?? '');

    expect(seen).toEqual([['Hummus'], ['Hummus'], []]);
  });

  it('does not fire for a failed save', async () => {
    const store = new ScriptedStore();
    const { service } = await ready(store);
    let calls = 0;
    service.onChanged(() => (calls += 1));

    store.failNext = true;
    await expect(service.add('Hummus')).rejects.toThrow();

    expect(calls).toBe(0);
  });

  it('a listener that throws is logged and the change stands', async () => {
    const { service, lines } = await ready();
    const later: number[] = [];
    service.onChanged(() => {
      throw new TypeError('Hummus listener broke');
    });
    service.onChanged(() => later.push(1));

    const list = await service.add('Hummus');

    expect(list.wishes).toHaveLength(1);
    expect(service.snapshot().list.wishes).toHaveLength(1);
    expect(later).toEqual([1]);
    expect(lines).toEqual(['A listener of wishlist changes failed (TypeError).']);
  });

  it('gives each listener its own copy', async () => {
    const { service } = await ready();
    service.onChanged((list) => list.wishes.splice(0));
    const seen: number[] = [];
    service.onChanged((list) => seen.push(list.wishes.length));

    await service.add('Hummus');

    expect(seen).toEqual([1]);
    expect(service.snapshot().list.wishes).toHaveLength(1);
  });
});

describe('WishlistService.snapshot', () => {
  it('snapshot is a copy', async () => {
    const { service } = await ready();
    await service.add('Hummus');

    const snapshot = service.snapshot();
    snapshot.list.wishes.length = 0;
    snapshot.list.gaveUpAdId = 'x';

    expect(service.snapshot().list.wishes).toHaveLength(1);
    expect(service.snapshot().list.gaveUpAdId).toBe('');
  });

  it('what add returns is a copy too', async () => {
    const { service } = await ready();
    const list = await service.add('Hummus');

    list.wishes.length = 0;

    expect(service.snapshot().list.wishes).toHaveLength(1);
  });

  it('never changes the list the store loaded', async () => {
    const store = new ScriptedStore();
    const loaded: Wishlist = Object.freeze({
      wishes: Object.freeze([]) as unknown as Wishlist['wishes'],
      startedAgainAt: '',
      gaveUpAdId: '',
    });
    store.loaded = { list: loaded, startedAgain: false };
    const { service } = await ready(store);

    await service.add('Hummus');
    await service.recordGaveUp('ad_1');

    expect(loaded).toEqual({ wishes: [], startedAgainAt: '', gaveUpAdId: '' });
    expect(EMPTY_WISHLIST.wishes).toEqual([]);
  });
});

describe('logging', () => {
  it('no log line contains the wish text', async () => {
    const store = new ScriptedStore();
    const { service, lines } = await ready(store);
    service.onChanged(() => {
      throw new Error('Secret pâté listener');
    });
    await service.add('Secret pâté').catch(() => undefined);

    store.failNext = true;
    await service.add('Secret brie').catch(() => undefined);

    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).not.toMatch(/pâté|brie|Secret/i);
  });
});
