import { describe, expect, it } from 'vitest';
import { BogoRuleError, newAd, type BogoAd } from '../domain/bogo';
import { AdReplacedError, BogoService } from './bogo-service';
import { MemoryBogoStore, type BogoStore } from './bogo-store';

const NOW = '2026-12-10T12:00:00.000Z';
const clock = () => new Date(NOW);

/** An ad of Publix Hummus (itm_1) and Baguette (itm_2), none marked, never matched. */
function anAd(adId = 'ad_1'): BogoAd {
  let next = 0;
  return newAd(
    [
      { name: 'Publix Hummus', details: '8 oz', savings: '', group: 'Deli', page: 1 },
      { name: 'Baguette', details: '', savings: '', group: 'Bakery', page: 1 },
    ],
    { storeName: 'Coweta Crossroads', validFrom: '2026-12-09', validTo: '2026-12-15' },
    { adId, newItemId: () => `itm_${++next}` },
    '2026-12-09T10:00:00.000Z',
  );
}

function setup(store: BogoStore = new MemoryBogoStore()) {
  const lines: string[] = [];
  const service = new BogoService(store, clock, (line) => lines.push(line));
  return { service, store, lines };
}

/** A store that can be told to fail, and whose saves can be held until released. */
class ScriptedStore implements BogoStore {
  saved: Array<BogoAd | null> = [];
  failNext = false;
  loadError: Error | null = null;
  /** When set, each save waits for the matching release before it finishes. */
  gates: Array<() => void> = [];
  hold = false;
  active = 0;
  maxActive = 0;

  load(): Promise<BogoAd | null> {
    return this.loadError ? Promise.reject(this.loadError) : Promise.resolve(null);
  }

  async save(ad: BogoAd | null): Promise<void> {
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      if (this.hold) await new Promise<void>((resolve) => this.gates.push(resolve));
      if (this.failNext) {
        this.failNext = false;
        throw new Error('disk full');
      }
      this.saved.push(structuredClone(ad));
    } finally {
      this.active -= 1;
    }
  }
}

describe('BogoService.replace', () => {
  it('saves and returns the new ad', async () => {
    const { service, store } = setup();
    await service.init();
    expect(service.current()).toBeNull();

    const ad = anAd();
    const returned = await service.replace(ad);

    expect(returned).toEqual(ad);
    expect(service.current()).toEqual(ad);
    expect(await store.load()).toEqual(ad);
  });

  it('hands out copies, so a caller cannot change the saved ad', async () => {
    const { service } = setup();
    await service.init();
    const returned = await service.replace(anAd());

    returned.storeName = 'Changed';
    const current = service.current();
    if (current) current.items.length = 0;

    expect(service.current()?.storeName).toBe('Coweta Crossroads');
    expect(service.current()?.items).toHaveLength(2);
  });
});

describe('BogoService marks and removals', () => {
  it('a mark for the saved ad is kept across a new service on the same store', async () => {
    const { service, store } = setup();
    await service.init();
    await service.replace(anAd());

    const marked = await service.mark('ad_1', 'itm_1', { toBuy: true });

    expect(marked.items[0]?.toBuyAt).toBe(NOW);
    const restarted = setup(store).service;
    await restarted.init();
    expect(restarted.current()?.items[0]?.toBuyAt).toBe(NOW);
  });

  it('removes an item and keeps that across a restart', async () => {
    const { service, store } = setup();
    await service.init();
    await service.replace(anAd());

    const after = await service.remove('ad_1', 'itm_1');

    expect(after.items.map((entry) => entry.id)).toEqual(['itm_2']);
    expect((await store.load())?.items.map((entry) => entry.id)).toEqual(['itm_2']);
  });

  it('lets a rule error for an unknown item through and changes nothing', async () => {
    const { service, store } = setup();
    await service.init();
    await service.replace(anAd());
    const before = await store.load();

    await expect(service.mark('ad_1', 'nope', { toBuy: true })).rejects.toBeInstanceOf(
      BogoRuleError,
    );
    await expect(service.remove('ad_1', 'nope')).rejects.toBeInstanceOf(BogoRuleError);

    expect(await store.load()).toEqual(before);
  });

  it('a mark, a remove or a match for a replaced ad: AdReplacedError for the first two, nothing for the match', async () => {
    const { service, store } = setup();
    await service.init();
    await service.replace(anAd('ad_1'));
    await service.replace(anAd('ad_2'));
    const heard: BogoAd[] = [];
    service.onChanged((ad) => heard.push(ad));

    await expect(service.mark('ad_1', 'itm_1', { toBuy: true })).rejects.toBeInstanceOf(
      AdReplacedError,
    );
    await expect(service.remove('ad_1', 'itm_1')).rejects.toBeInstanceOf(AdReplacedError);
    await service.recordMatches('ad_1', [{ itemId: 'itm_1', same: ['p1'], similar: [] }], ['p1']);
    await service.recordMatchGaveUp('ad_1');

    const saved = await store.load();
    expect(saved?.id).toBe('ad_2');
    expect(saved?.items.every((entry) => entry.toBuyAt === '')).toBe(true);
    expect(saved?.matchedAt).toBe('');
    expect(saved?.matchGaveUp).toBe(false);
    expect(heard).toEqual([]);
  });

  it('a mark when there is no ad at all is also AdReplacedError', async () => {
    const { service } = setup();
    await service.init();

    await expect(service.mark('ad_1', 'itm_1', { toBuy: true })).rejects.toBeInstanceOf(
      AdReplacedError,
    );
  });
});

describe('BogoService matches', () => {
  it('records the matches with the time and what stock was seen', async () => {
    const { service, store } = setup();
    await service.init();
    await service.replace(anAd());

    await service.recordMatches(
      'ad_1',
      [{ itemId: 'itm_1', same: ['p1'], similar: ['p2'] }],
      ['p1', 'p2'],
    );

    const saved = await store.load();
    expect(saved?.matchedAt).toBe(NOW);
    expect(saved?.matchSeenProductIds).toEqual(['p1', 'p2']);
    expect(saved?.items[0]?.sameProductIds).toEqual(['p1']);
    expect(saved?.items[0]?.similarProductIds).toEqual(['p2']);
  });

  it('records that the matcher gave up, and keeps marks', async () => {
    const { service, store } = setup();
    await service.init();
    await service.replace(anAd());
    await service.mark('ad_1', 'itm_2', { toBuy: true });

    await service.recordMatchGaveUp('ad_1');

    const saved = await store.load();
    expect(saved?.matchGaveUp).toBe(true);
    expect(saved?.items[1]?.toBuyAt).toBe(NOW);
  });
});

describe('BogoService when things go wrong', () => {
  it('a store that fails leaves the ad as it was and rejects', async () => {
    const store = new ScriptedStore();
    const { service } = setup(store);
    await service.init();
    await service.replace(anAd());
    const before = service.current();

    store.failNext = true;
    await expect(service.mark('ad_1', 'itm_1', { toBuy: true })).rejects.toThrow('disk full');

    expect(service.current()).toEqual(before);
    // The failure blocks nothing behind it.
    const marked = await service.mark('ad_1', 'itm_1', { toBuy: true });
    expect(marked.items[0]?.toBuyAt).toBe(NOW);
  });

  it('a failed replace keeps the earlier ad', async () => {
    const store = new ScriptedStore();
    const { service } = setup(store);
    await service.init();
    await service.replace(anAd('ad_1'));

    store.failNext = true;
    await expect(service.replace(anAd('ad_2'))).rejects.toThrow('disk full');

    expect(service.current()?.id).toBe('ad_1');
  });

  it('two changes at once are applied one after the other', async () => {
    const store = new ScriptedStore();
    const { service } = setup(store);
    await service.init();
    await service.replace(anAd());

    store.hold = true;
    const first = service.mark('ad_1', 'itm_1', { toBuy: true });
    const second = service.mark('ad_1', 'itm_2', { toBuy: true });
    // Let the first save start; the second must not have started with it.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(store.gates).toHaveLength(1);
    store.gates.shift()?.();
    await first;
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(store.gates).toHaveLength(1);
    store.gates.shift()?.();
    const result = await second;

    expect(store.maxActive).toBe(1);
    // The second change was built on the first one's result, so both marks are there.
    expect(result.items.map((entry) => entry.toBuyAt !== '')).toEqual([true, true]);
    expect(store.saved.at(-1)?.items.map((entry) => entry.toBuyAt !== '')).toEqual([true, true]);
  });

  it('a mark queued behind a replace is judged against the new ad', async () => {
    const store = new ScriptedStore();
    const { service } = setup(store);
    await service.init();
    await service.replace(anAd('ad_1'));

    store.hold = true;
    const replacing = service.replace(anAd('ad_2'));
    const marking = service.mark('ad_1', 'itm_1', { toBuy: true });
    const outcome = marking.catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 5));
    store.gates.shift()?.();
    await replacing;

    expect(await outcome).toBeInstanceOf(AdReplacedError);
  });

  it('init never rejects, even when the store throws, and logs once without content', async () => {
    const store = new ScriptedStore();
    store.loadError = Object.assign(new Error('SECRET-detail'), { code: 'EACCES' });
    const { service, lines } = setup(store);

    await expect(service.init()).resolves.toBeUndefined();

    expect(service.current()).toBeNull();
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('SECRET');
  });
});

describe('BogoService.onChanged', () => {
  it('fires once per saved change and a throwing listener does not fail it', async () => {
    const { service, lines } = setup();
    await service.init();
    const heard: BogoAd[] = [];
    service.onChanged(() => {
      throw new Error('listener broke');
    });
    service.onChanged((ad) => heard.push(ad));

    await service.replace(anAd());
    const marked = await service.mark('ad_1', 'itm_1', { toBuy: true });
    await service.recordMatches('ad_1', [], []);

    expect(heard).toHaveLength(3);
    expect(heard[1]).toEqual(marked);
    // The throwing listener was logged each time and nobody else was hurt.
    expect(lines).toHaveLength(3);
  });

  it('does not fire for a change that failed', async () => {
    const store = new ScriptedStore();
    const { service } = setup(store);
    await service.init();
    const heard: BogoAd[] = [];
    service.onChanged((ad) => heard.push(ad));

    store.failNext = true;
    await expect(service.replace(anAd())).rejects.toThrow();

    expect(heard).toEqual([]);
  });
});
