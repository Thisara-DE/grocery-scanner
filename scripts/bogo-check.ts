// A hand-run check of the BOGO page reader against the real Claude API. It is NOT a test (Vitest
// does not match it, and no test may call Claude). Run it with:
//   npm run bogo-check -- <folder> [model]
//
// It reads every .jpg / .jpeg in the folder, in name order, as one ad page each, and prints per page
// the seconds taken, the input and output tokens, the sale dates and store, and each item as
// `group | name | details | savings`, so a person can compare them with the page by eye. The client
// takes no arguments: it uses the `ant auth login` sign-in or ANTHROPIC_API_KEY from the environment
// or .env. This script never reads, prints or stores a key, and it never writes the images anywhere.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { bogoGroups } from '../src/domain/bogo';
import {
  BogoCallFailedError,
  BogoUnavailableError,
  type PageContext,
} from '../src/server/bogo-reader';
import { createClaudePageReader } from '../src/server/claude-bogo';

const DEFAULT_MODEL = 'claude-opus-5-5';

/** Today as YYYY-MM-DD in this computer's own time zone. */
function todayLocal(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

async function main(): Promise<void> {
  const [folder, model = DEFAULT_MODEL] = process.argv.slice(2);
  if (folder === undefined) {
    console.error('Usage: npm run bogo-check -- <folder> [model]');
    process.exitCode = 1;
    return;
  }

  const files = (await readdir(folder))
    .filter((file) => /\.jpe?g$/i.test(file))
    .sort((a, b) => a.localeCompare(b));
  if (files.length === 0) {
    console.error(`No .jpg or .jpeg files in ${folder}.`);
    process.exitCode = 1;
    return;
  }

  // The reader does not return token counts, so a thin wrapper around the client notes them.
  const real = new Anthropic();
  let lastUsage = { input: 0, output: 0 };
  const client = {
    messages: {
      parse: async (...args: Parameters<typeof real.messages.parse>) => {
        const reply = await real.messages.parse(...args);
        lastUsage = { input: reply.usage.input_tokens, output: reply.usage.output_tokens };
        return reply;
      },
    },
  } as unknown as Pick<Anthropic, 'messages'>;
  const reader = createClaudePageReader({ client, model });

  // Pantry types are not known here, so the groups are the store sections and the starting types.
  const groups = bogoGroups([]);
  const today = todayLocal();
  console.log(`Model ${model}, today ${today}, ${files.length} page(s) in ${folder}`);

  let totalItems = 0;
  let totalSeconds = 0;
  const totals = { input: 0, output: 0 };
  for (const [index, file] of files.entries()) {
    const context: PageContext = { page: index + 1, groups, today };
    const started = Date.now();
    try {
      const reading = await reader.read(await readFile(join(folder, file)), context);
      const seconds = (Date.now() - started) / 1000;
      totalSeconds += seconds;
      totalItems += reading.items.length;
      totals.input += lastUsage.input;
      totals.output += lastUsage.output;
      console.log(
        `\n${file}: ${seconds.toFixed(1)} s, ${lastUsage.input} in / ${lastUsage.output} out tokens, ${reading.items.length} item(s)`,
      );
      console.log(
        `  dates ${reading.validFrom ?? '-'} to ${reading.validTo ?? '-'}, store ${reading.storeName ?? '-'}`,
      );
      for (const item of reading.items) {
        console.log(`  ${item.group} | ${item.name} | ${item.details} | ${item.savings}`);
      }
    } catch (error) {
      if (error instanceof BogoUnavailableError) {
        // No page can be read, so stop here instead of repeating the same failure.
        console.error(`\n${file}: stopped. ${error.message}`);
        process.exitCode = 1;
        return;
      }
      // The message of a failed page is safe to show; anything else shows its class name only.
      console.error(
        `\n${file}: ${
          error instanceof BogoCallFailedError
            ? `failed (${error.kind}): ${error.message}`
            : `error: ${error instanceof Error ? error.name : 'unknown'}`
        }`,
      );
      process.exitCode = 1;
    }
  }
  console.log(
    `\nTotal: ${totalItems} item(s), ${totalSeconds.toFixed(1)} s, ${totals.input} in / ${totals.output} out tokens`,
  );
}

await main();
