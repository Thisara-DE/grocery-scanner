// Builds a small, obviously fictional pantry and writes it to data/demo.json, replacing that file.
// Run it with `npm run demo` (which then starts the app on it) or on its own: `npx tsx scripts/seed-demo.ts`.
//
// The demo lives in its own file so it can never mix with the household's real pantry. To make
// that certain, this script refuses to write to any file that is not named demo.json.

import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyCommand } from '../src/domain/apply';
import { CommandSchema, type Command } from '../src/domain/commands';
import { emptyState, type PantryState } from '../src/domain/records';
import { FileStore } from '../src/server/file-store';

export const DEMO_FILE_NAME = 'demo.json';
export const DEMO_DATA_FILE = path.join('data', DEMO_FILE_NAME);

/** The calendar day (YYYY-MM-DD) that is `days` days from `from`. */
function dayFrom(from: Date, days: number): string {
  return new Date(from.getTime() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function bestBefore(normalizedDate: string) {
  return { dateKind: 'best_before', precision: 'day', normalizedDate, sourceType: 'manual_label' };
}

/** A command checked by the real schema, so the demo can never hold something the app rejects. */
function command(input: Record<string, unknown>): Command {
  return CommandSchema.parse({ operationId: randomUUID(), ...input });
}

/** The demo pantry, built by running real commands. Dates are counted from `now`. */
export function buildDemoState(now: Date): PantryState {
  const at = now.toISOString();
  let state = emptyState();
  const run = (next: Command) => {
    state = applyCommand(state, next, at);
  };

  // Two lots of chickpeas: one coming up soon, one far off. Different dates never merge.
  const firstChickpeas = command({
    action: 'add',
    mode: 'initial_count',
    product: {
      newProduct: { name: 'Demo chickpeas', brand: 'Demo Foods', netQuantity: 400, netUnit: 'g' },
    },
    quantity: 3,
    location: 'Pantry',
    dates: [bestBefore(dayFrom(now, 20))],
    scans: [],
  });
  run(firstChickpeas);
  const chickpeasId = state.products.find(
    (product) => product.name === 'Demo chickpeas',
  )?.product_id;
  if (chickpeasId === undefined) throw new Error('The demo chickpeas were not created');
  run(
    command({
      action: 'add',
      mode: 'initial_count',
      product: { productId: chickpeasId },
      quantity: 2,
      location: 'Pantry',
      dates: [bestBefore(dayFrom(now, 400))],
      scans: [],
    }),
  );
  // One used, so the history on the stock page has something in it.
  run(
    command({
      action: 'use',
      stockId: `stk_${firstChickpeas.operationId}`,
      quantity: 1,
      reason: 'used',
    }),
  );

  // No readable date: stays "Date unknown".
  run(
    command({
      action: 'add',
      mode: 'initial_count',
      product: { newProduct: { name: 'Demo tomato paste', brand: 'Demo Foods' } },
      quantity: 4,
      location: 'Pantry',
      dates: [],
      scans: [],
    }),
  );

  // A date that has already passed.
  run(
    command({
      action: 'add',
      mode: 'initial_count',
      product: {
        newProduct: { name: 'Demo rice', brand: 'Demo Mills', netQuantity: 1, netUnit: 'kg' },
      },
      quantity: 1,
      location: 'Garage shelf',
      dates: [bestBefore(dayFrom(now, -10))],
      scans: [],
    }),
  );

  return state;
}

/**
 * Writes the demo pantry to `filePath`, replacing it. Throws, and writes nothing, unless the file
 * is named demo.json.
 */
export async function seedDemo(filePath: string, now: Date = new Date()): Promise<void> {
  if (path.basename(filePath) !== DEMO_FILE_NAME) {
    throw new Error(
      `Refusing to write ${filePath}: the demo seed only writes a file named ${DEMO_FILE_NAME}`,
    );
  }
  const state = buildDemoState(now);
  const lastOperation = state.operations.at(-1);
  if (lastOperation === undefined) throw new Error('The demo pantry has no operations');
  await new FileStore(filePath).commit(lastOperation, state);
}

// Run directly (`tsx scripts/seed-demo.ts`), not imported by a test or by scripts/demo.ts.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await seedDemo(DEMO_DATA_FILE);
  console.log(`Demo pantry written to ${DEMO_DATA_FILE}`);
}
