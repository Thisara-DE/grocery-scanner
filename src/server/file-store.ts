// Keeps the journal in one JSON file: { "version": 1, "operations": [...] }.
//
// A save writes a temp file next to the real one and then renames it over it. A rename replaces
// the whole file in one step, so a crash or a full disk can leave an old file or a new file but
// never half of each.

import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { OperationRecord, PantryState } from '../domain/records';
import { StoreCorruptError, type PantryStore } from './store';

// Every row is plain text. Strict objects, so a file with surprise fields is reported, not
// quietly accepted and then lost on the next save.
const FileSchema = z.strictObject({
  version: z.literal(1),
  operations: z.array(
    z.strictObject({
      operation_id: z.string(),
      action: z.string(),
      occurred_at: z.string(),
      payload_json: z.string(),
    }),
  ),
});

// On Windows, Dropbox or antivirus can hold a file open for a moment, which makes the rename fail
// with one of these codes. Waiting a little and trying again usually works.
const RETRYABLE_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RETRY_PAUSES_MS = [50, 100, 200, 400, 800];

/** The file functions a FileStore uses where tests need to replace them. */
export interface FileStoreOptions {
  rename?: (from: string, to: string) => Promise<void>;
  sleep?: (milliseconds: number) => Promise<void>;
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

export class FileStore implements PantryStore {
  private readonly renameFile: (from: string, to: string) => Promise<void>;
  private readonly sleep: (milliseconds: number) => Promise<void>;

  constructor(
    private readonly filePath: string,
    options: FileStoreOptions = {},
  ) {
    this.renameFile = options.rename ?? rename;
    this.sleep =
      options.sleep ??
      ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  }

  async load(): Promise<OperationRecord[]> {
    let text: string;
    try {
      text = await readFile(this.filePath, 'utf8');
    } catch (error) {
      // No file yet is a new household, not a problem. Any other read error is passed on.
      if (errorCode(error) === 'ENOENT') return [];
      throw error;
    }

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (error) {
      throw new StoreCorruptError(`${this.filePath} is not valid JSON`, { cause: error });
    }

    const parsed = FileSchema.safeParse(json);
    if (!parsed.success) {
      throw new StoreCorruptError(
        `${this.filePath} is not a version 1 pantry file: ${parsed.error.message}`,
        { cause: parsed.error },
      );
    }
    return parsed.data.operations;
  }

  async commit(_operation: OperationRecord, next: PantryState): Promise<void> {
    const text = `${JSON.stringify({ version: 1, operations: next.operations }, null, 2)}\n`;
    await mkdir(path.dirname(this.filePath), { recursive: true });

    // A random name, so two writers can never share a temp file.
    const tempPath = `${this.filePath}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeAndFlush(tempPath, text);
      await this.renameWithRetry(tempPath);
    } catch (error) {
      // Do not leave the temp file behind. The real file was not touched.
      await rm(tempPath, { force: true });
      throw error;
    }
  }

  private async renameWithRetry(tempPath: string): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.renameFile(tempPath, this.filePath);
        return;
      } catch (error) {
        const pause = RETRY_PAUSES_MS[attempt];
        if (pause === undefined || !RETRYABLE_CODES.has(errorCode(error) ?? '')) throw error;
        await this.sleep(pause);
      }
    }
  }
}

/** Writes the text and asks the disk to store it before returning, so the rename is safe. */
async function writeAndFlush(filePath: string, text: string): Promise<void> {
  const handle = await open(filePath, 'w');
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}
