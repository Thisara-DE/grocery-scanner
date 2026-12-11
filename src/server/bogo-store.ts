// Where the saved weekly ad is kept: its own JSON file beside the pantry file, { "version": 1,
// "ad": {...} | null }. It is never part of the pantry journal, so a damaged or missing ad file
// cannot stop the pantry from loading.
//
// A save is written the way file-store.ts writes the journal (temp file, flush, rename with a retry),
// so a crash leaves the old ad or the new ad, never half of each. Unlike the journal, a file that
// cannot be read is set aside and the app carries on with no ad: the ad is easy to upload again.

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { BogoAd } from '../domain/bogo';
import { errorCode, renameWithRetry, writeAndFlush, type FileStoreOptions } from './file-store';

export interface BogoStore {
  /** The saved ad, or null when there is none. */
  load(): Promise<BogoAd | null>;
  /** Saves the ad (null clears it). If this rejects, nothing was saved. */
  save(ad: BogoAd | null): Promise<void>;
}

/** Keeps the ad in memory. Used by tests and when no data file is configured. */
export class MemoryBogoStore implements BogoStore {
  private ad: BogoAd | null = null;

  load(): Promise<BogoAd | null> {
    return Promise.resolve(structuredClone(this.ad));
  }

  save(ad: BogoAd | null): Promise<void> {
    // A copy, so the caller changing its ad later cannot change what is stored.
    this.ad = structuredClone(ad);
    return Promise.resolve();
  }
}

/** data/pantry.json gives data/pantry.bogo.json; a name without .json gets .bogo.json added. */
export function bogoFilePath(dataFile: string): string {
  // Plain text work, not path.join, so the folder part is left exactly as given.
  return /\.json$/i.test(dataFile)
    ? `${dataFile.slice(0, -'.json'.length)}.bogo.json`
    : `${dataFile}.bogo.json`;
}

// Strict objects, so a file with a surprise field is set aside instead of quietly accepted and then
// lost on the next save. This must list every field of BogoAd and BogoItem (domain/bogo.ts).
const ItemSchema = z.strictObject({
  name: z.string(),
  details: z.string(),
  savings: z.string(),
  group: z.string(),
  id: z.string(),
  page: z.number().int(),
  sameProductIds: z.array(z.string()),
  similarProductIds: z.array(z.string()),
  toBuyAt: z.string(),
  bought: z.boolean(),
});

const AdSchema = z.strictObject({
  id: z.string(),
  storeName: z.string(),
  validFrom: z.string(),
  validTo: z.string(),
  savedAt: z.string(),
  items: z.array(ItemSchema),
  matchedAt: z.string(),
  matchGaveUp: z.boolean(),
  matchSeenProductIds: z.array(z.string()),
});

const FileSchema = z.strictObject({
  version: z.literal(1),
  ad: AdSchema.nullable(),
});

export class BogoFileStore implements BogoStore {
  private readonly renameFile: (from: string, to: string) => Promise<void>;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly writeTemp: (tempPath: string, text: string) => Promise<void>;
  private readonly removeTemp: (tempPath: string) => Promise<void>;

  /** `log` gets one line when a file is set aside. The options replace file functions in tests. */
  constructor(
    private readonly filePath: string,
    private readonly log: (line: string) => void,
    options: FileStoreOptions = {},
  ) {
    this.renameFile = options.rename ?? rename;
    this.sleep =
      options.sleep ??
      ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.writeTemp = options.writeTemp ?? writeAndFlush;
    this.removeTemp = options.remove ?? ((tempPath) => rm(tempPath, { force: true }));
  }

  async load(): Promise<BogoAd | null> {
    let text: string;
    try {
      text = await readFile(this.filePath, 'utf8');
    } catch (error) {
      // No file yet is no ad. Any other read error is passed on for the caller to log.
      if (errorCode(error) === 'ENOENT') return null;
      throw error;
    }

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return this.setAside('it is not valid JSON');
    }
    const parsed = FileSchema.safeParse(json);
    if (!parsed.success) return this.setAside('it is not a version 1 BOGO file');
    return parsed.data.ad;
  }

  async save(ad: BogoAd | null): Promise<void> {
    const text = `${JSON.stringify({ version: 1, ad }, null, 2)}\n`;
    await mkdir(path.dirname(this.filePath), { recursive: true });

    // A random name, so two writers can never share a temp file.
    const tempPath = `${this.filePath}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await this.writeTemp(tempPath, text);
      await renameWithRetry(this.renameFile, this.sleep, tempPath, this.filePath);
    } catch (error) {
      // The real file was not touched. If cleaning up fails too, that must not hide the error that
      // matters, so it is ignored.
      await this.removeTemp(tempPath).catch(() => {});
      throw error;
    }
  }

  /**
   * Renames the unreadable file out of the way, so the next save does not destroy it, and carries
   * on with no ad. The line names the file and the kind of problem, never what the file says.
   */
  private async setAside(reason: string): Promise<null> {
    const asideName = `${this.filePath}.unreadable-${Date.now()}`;
    await renameWithRetry(this.renameFile, this.sleep, this.filePath, asideName);
    this.log(`The BOGO ad file ${path.basename(this.filePath)} was set aside because ${reason}.`);
    return null;
  }
}
