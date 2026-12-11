// Keeps the journal in one JSON file: { "version": 1, "operations": [...] }.
//
// A save writes a temp file next to the real one and then renames it over it. A rename replaces
// the whole file in one step, so a crash or a full disk can leave an old file or a new file but
// never half of each.
//
// The server reads the file once, when it starts, and every save rewrites the whole file from what
// it holds in memory. If another program changes the file meanwhile (Dropbox bringing in a copy
// from a second computer, a restored backup, a second server), that save would silently throw the
// other changes away. So the store remembers the file's size and modified time, and refuses to
// save when they are not what it left.

import { randomBytes } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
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
  /** Writes the text to the temp file and flushes it to disk. */
  writeTemp?: (tempPath: string, text: string) => Promise<void>;
  /** Deletes a leftover temp file. */
  remove?: (tempPath: string) => Promise<void>;
}

/** The pantry file is not the one this app last saw: something else wrote to it. */
export class JournalChangedError extends Error {
  constructor() {
    super(
      'The pantry file was changed outside this app. Restart the app to load the latest version.',
    );
    this.name = 'JournalChangedError';
  }
}

/** What the file looked like: its size and modified time, or "absent" when there was no file. */
type FileStamp = { size: number; mtimeMs: number } | 'absent';

const sameStamp = (a: FileStamp, b: FileStamp): boolean =>
  a === 'absent' || b === 'absent' ? a === b : a.size === b.size && a.mtimeMs === b.mtimeMs;

export function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, (character) => `\\${character}`);
}

export class FileStore implements PantryStore {
  private readonly renameFile: (from: string, to: string) => Promise<void>;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly writeTemp: (tempPath: string, text: string) => Promise<void>;
  private readonly removeTemp: (tempPath: string) => Promise<void>;
  /** The file as this store last saw it. Undefined until the first load or save. */
  private lastSeen: FileStamp | undefined;

  constructor(
    private readonly filePath: string,
    options: FileStoreOptions = {},
  ) {
    this.renameFile = options.rename ?? rename;
    this.sleep =
      options.sleep ??
      ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.writeTemp = options.writeTemp ?? writeAndFlush;
    this.removeTemp = options.remove ?? ((tempPath) => rm(tempPath, { force: true }));
  }

  async load(): Promise<OperationRecord[]> {
    await this.removeStaleTempFiles();
    // Looked at before reading: if the file changes in between, the next save is refused, which
    // is the safe way round.
    const stamp = await this.stamp();

    let text: string;
    try {
      text = await readFile(this.filePath, 'utf8');
    } catch (error) {
      // No file yet is a new household, not a problem. Any other read error is passed on.
      if (errorCode(error) === 'ENOENT') {
        this.lastSeen = stamp;
        return [];
      }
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
    this.lastSeen = stamp;
    return parsed.data.operations;
  }

  async commit(_operation: OperationRecord, next: PantryState): Promise<void> {
    // A store that has not loaded or saved anything has nothing to compare with (the demo seed
    // writes a fresh file this way). The server always loads first.
    if (this.lastSeen !== undefined && !sameStamp(this.lastSeen, await this.stamp())) {
      throw new JournalChangedError();
    }

    const text = `${JSON.stringify({ version: 1, operations: next.operations }, null, 2)}\n`;
    await mkdir(path.dirname(this.filePath), { recursive: true });

    // A random name, so two writers can never share a temp file.
    const tempPath = `${this.filePath}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await this.writeTemp(tempPath, text);
      await this.renameWithRetry(tempPath);
    } catch (error) {
      // Do not leave the temp file behind. The real file was not touched. If cleaning up fails
      // too, that must not hide the error that matters, so it is ignored.
      await this.removeTemp(tempPath).catch(() => {});
      throw error;
    }
    this.lastSeen = await this.stamp();
  }

  private async stamp(): Promise<FileStamp> {
    try {
      const { size, mtimeMs } = await stat(this.filePath);
      return { size, mtimeMs };
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return 'absent';
      throw error;
    }
  }

  /** Deletes temp files that an earlier crash left next to the data file. Best effort. */
  private async removeStaleTempFiles(): Promise<void> {
    const folder = path.dirname(this.filePath);
    let names: string[];
    try {
      names = await readdir(folder);
    } catch {
      return; // No folder yet: nothing to clean.
    }
    // Only this store's own pattern, <file>.<hex>.tmp; every other file is left alone.
    const own = new RegExp(`^${escapeForRegExp(path.basename(this.filePath))}\\.[0-9a-f]+\\.tmp$`);
    await Promise.all(
      names
        .filter((name) => own.test(name))
        .map((name) => this.removeTemp(path.join(folder, name)).catch(() => {})),
    );
  }

  private renameWithRetry(tempPath: string): Promise<void> {
    return renameWithRetry(this.renameFile, this.sleep, tempPath, this.filePath);
  }
}

/** Renames, waiting and trying again while another program holds a file. Shared with the BOGO store. */
export async function renameWithRetry(
  renameFile: (from: string, to: string) => Promise<void>,
  sleep: (milliseconds: number) => Promise<void>,
  from: string,
  to: string,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await renameFile(from, to);
      return;
    } catch (error) {
      const pause = RETRY_PAUSES_MS[attempt];
      if (pause === undefined || !RETRYABLE_CODES.has(errorCode(error) ?? '')) throw error;
      await sleep(pause);
    }
  }
}

/** Writes the text and asks the disk to store it before returning, so the rename is safe. */
export async function writeAndFlush(filePath: string, text: string): Promise<void> {
  const handle = await open(filePath, 'w');
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } catch (error) {
    // Close without letting a second failure replace the one that matters.
    await handle.close().catch(() => {});
    throw error;
  }
  // After a good write, a failing close is a real problem, so it is reported.
  await handle.close();
}
