// A hand-run check of the wishlist matcher against the real Claude API. It is NOT a test (Vitest does
// not match it, and no test may call Claude). Run it with:
//   npm run wishlist-check -- <bogo.json> <wishes.txt> [model]
//
// <bogo.json> is a copy of a saved ad file (pantry.bogo.json, from a local run or the Railway volume).
// <wishes.txt> has one wish per line, in the household's own words; blank lines are skipped. Put both
// in the git-ignored folder wishlist-check/ so neither is committed by accident. The files are only
// read, never changed.
//
// It prints, per wish, the matched items as `name | details`, or `(no match)`, so a person can judge
// them against the ad by eye, then the seconds taken. The checker does not return token counts, so
// a thin wrapper around the client notes them from the reply and they are printed too. The client takes
// no arguments: it uses the `ant auth login` sign-in or ANTHROPIC_API_KEY from the environment or
// .env. This script never reads, prints or stores a key.

import { readFile } from 'node:fs/promises';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { WISHLIST_LIMITS } from '../src/domain/wishlist';
import { BogoCallFailedError, BogoUnavailableError } from '../src/server/bogo-reader';
import { createClaudeWishChecker } from '../src/server/claude-wishlist';

const DEFAULT_MODEL = 'claude-opus-5-5';

// Only what the check reads. The other fields of the saved ad are not this script's business, so they
// are not validated here (bogo-store.ts is the one place that checks the whole file).
const SavedAdFile = z.object({
  version: z.literal(1),
  ad: z
    .object({
      items: z.array(z.object({ name: z.string(), details: z.string() })),
    })
    .nullable(),
});

async function main(): Promise<void> {
  const [adPath, wishesPath, model = DEFAULT_MODEL] = process.argv.slice(2);
  if (adPath === undefined || wishesPath === undefined) {
    console.error('Usage: npm run wishlist-check -- <bogo.json> <wishes.txt> [model]');
    process.exitCode = 1;
    return;
  }

  const saved = SavedAdFile.safeParse(JSON.parse(await readFile(adPath, 'utf8')));
  if (!saved.success) {
    console.error(`${adPath} is not a version 1 saved ad file.`);
    process.exitCode = 1;
    return;
  }
  if (saved.data.ad === null || saved.data.ad.items.length === 0) {
    console.error(`${adPath} holds no ad items to check against.`);
    process.exitCode = 1;
    return;
  }
  const items = saved.data.ad.items.map(({ name, details }) => ({ name, details }));

  const wishes = (await readFile(wishesPath, 'utf8'))
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (wishes.length === 0) {
    console.error(`${wishesPath} holds no wishes.`);
    process.exitCode = 1;
    return;
  }

  // The checker does not return token counts, so a thin wrapper around the client notes them.
  const real = new Anthropic();
  let usage = { input: 0, output: 0 };
  const client = {
    messages: {
      parse: async (...args: Parameters<typeof real.messages.parse>) => {
        const reply = await real.messages.parse(...args);
        usage = { input: reply.usage.input_tokens, output: reply.usage.output_tokens };
        return reply;
      },
    },
  } as unknown as Pick<Anthropic, 'messages'>;
  const checker = createClaudeWishChecker({ client, model });

  console.log(`Model ${model}, ${wishes.length} wish(es), ${items.length} ad item(s)`);
  const started = Date.now();
  try {
    const answers = await checker.check(wishes, items);
    const seconds = (Date.now() - started) / 1000;
    for (const [index, wish] of wishes.entries()) {
      console.log(`\n${wish}`);
      const found = answers
        .filter((answer) => answer.wish === index)
        .flatMap((answer) => answer.items);
      // Cut the way the tab cuts (first-seen order), then listed in ad order.
      const positions = [...new Set(found)]
        .slice(0, WISHLIST_LIMITS.dealsPerWish)
        .sort((a, b) => a - b);
      if (positions.length === 0) {
        console.log('  (no match)');
        continue;
      }
      for (const position of positions) {
        const item = items[position];
        if (item !== undefined) console.log(`  ${item.name} | ${item.details}`);
      }
    }
    console.log(`\n${seconds.toFixed(1)} s, ${usage.input} in / ${usage.output} out tokens`);
  } catch (error) {
    if (error instanceof BogoUnavailableError) {
      console.error(`\nStopped. ${error.message}`);
    } else if (error instanceof BogoCallFailedError) {
      console.error(`\nFailed (${error.kind}): ${error.message}`);
    } else {
      // Anything else shows its class name only.
      console.error(`\nError: ${error instanceof Error ? error.name : 'unknown'}`);
    }
    process.exitCode = 1;
  }
}

await main();
