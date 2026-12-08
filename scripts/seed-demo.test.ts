import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { replay } from '../src/domain/apply';
import { buildPantryView } from '../src/domain/view';
import { FileStore } from '../src/server/file-store';
import { seedDemo } from './seed-demo';

const NOW = new Date('2026-12-08T09:00:00.000Z');

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'pantry-demo-'));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

describe('seedDemo', () => {
  it('writes a small pantry of obviously fictional products that loads like any pantry file', async () => {
    const file = path.join(folder, 'demo.json');

    await seedDemo(file, NOW);

    const state = replay(await new FileStore(file).load());
    const names = state.products.map((product) => product.name).sort();
    expect(names).toEqual(['Demo chickpeas', 'Demo rice', 'Demo tomato paste']);
    expect(state.products.every((product) => product.gtin14 === '')).toBe(true);
    expect(state.stock.length).toBeGreaterThanOrEqual(3);
    expect(state.stock.every((stock) => (stock.package_count ?? 0) >= 0)).toBe(true);
  });

  it('shows the pantry screens something to draw: two date groups, a passed date and an unknown date', async () => {
    const file = path.join(folder, 'demo.json');

    await seedDemo(file, NOW);

    const rows = buildPantryView(replay(await new FileStore(file).load()), '2026-12-08');
    const statuses = rows.map((row) => row.date_status);
    expect(rows.filter((row) => row.name === 'Demo chickpeas')).toHaveLength(2);
    expect(statuses).toContain('passed');
    expect(statuses).toContain('within_30_days');
    expect(rows.some((row) => row.date_unknown)).toBe(true);
  });

  it('replaces whatever the demo file held', async () => {
    const file = path.join(folder, 'demo.json');
    await writeFile(file, 'not a pantry at all');

    await seedDemo(file, NOW);
    await seedDemo(file, NOW);

    const text = await readFile(file, 'utf8');
    expect(JSON.parse(text)).toMatchObject({ version: 1 });
    expect(replay(await new FileStore(file).load()).products).toHaveLength(3);
  });

  it.each(['pantry.json', 'demo.json.bak', 'my-demo.json', 'demo.txt', 'DEMO.JSON'])(
    'refuses to write to a file named %s, and leaves it alone',
    async (name) => {
      const file = path.join(folder, name);
      await writeFile(file, 'household data');

      await expect(seedDemo(file, NOW)).rejects.toThrow(/demo\.json/);

      expect(await readFile(file, 'utf8')).toBe('household data');
    },
  );

  it('refuses the household data path, even by a roundabout spelling', async () => {
    const household = path.join(folder, 'data', 'pantry.json');

    await expect(
      seedDemo(path.join(folder, 'data', '..', 'data', 'pantry.json'), NOW),
    ).rejects.toThrow(/demo\.json/);
    await expect(readFile(household, 'utf8')).rejects.toThrow();
  });
});
