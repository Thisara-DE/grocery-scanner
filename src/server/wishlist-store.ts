// Where the household wishlist is kept: its own JSON file beside the pantry file,
// { "version": 1, "wishes": [...], "startedAgainAt": "", "gaveUpAdId": "" }. It is never part of
// the pantry journal or the ad file, so a damaged wishlist cannot stop either from loading.
//
// Unlike the ad, the wishlist cannot be made again by uploading something: it is what the
// household typed in. So the rules are stricter than bogo-store.ts:
//   - A file that is there but cannot be read (a read error other than "no such file", or a
//     version this code does not know) is never renamed and never written. load() throws.
//   - Only a file that is not JSON, or not this shape, is set aside, and the list starts again.
//   - Every object is a loose object, so a field a newer version of the app added is kept when
//     the file is read and written back by the next save.
//
// A save is written the way bogo-store.ts writes the ad (temp file, flush, rename with a retry),
// so a crash leaves the old file or the new file, never half of each.

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { EMPTY_WISHLIST, type Wishlist } from '../domain/wishlist';
import { errorCode, renameWithRetry, writeAndFlush, type FileStoreOptions } from './file-store';

/**
 * The wishlist file is there but must not be touched: a read error, or a version above 1. `kind`
 * is the error code (such as EISDIR) or 'newer_version'; it is safe to log, the file's content is not.
 */
export class WishlistUnreadableError extends Error {
  readonly kind: string;

  constructor(kind: string, options?: ErrorOptions) {
    super(`The wishlist file cannot be read (${kind})`, options);
    this.name = 'WishlistUnreadableError';
    this.kind = kind;
  }
}

export interface WishlistStore {
  /** @throws WishlistUnreadableError. `startedAgain` is true when a damaged file was set aside just now. */
  load(): Promise<{ list: Wishlist; startedAgain: boolean }>;
  /** Saves the list. If this rejects, nothing was saved. */
  save(list: Wishlist): Promise<void>;
}

/** Keeps the list in memory. Used by tests and when no data file is configured. */
export class MemoryWishlistStore implements WishlistStore {
  private list: Wishlist = EMPTY_WISHLIST;

  load(): Promise<{ list: Wishlist; startedAgain: boolean }> {
    return Promise.resolve({ list: structuredClone(this.list), startedAgain: false });
  }

  save(list: Wishlist): Promise<void> {
    // A copy, so the caller changing its list later cannot change what is stored.
    this.list = structuredClone(list);
    return Promise.resolve();
  }
}

/** data/pantry.json gives data/pantry.wishlist.json; a name without .json gets .wishlist.json added. */
export function wishlistFilePath(dataFile: string): string {
  // Plain text work, not path.join, so the folder part is left exactly as given.
  return /\.json$/i.test(dataFile)
    ? `${dataFile.slice(0, -'.json'.length)}.wishlist.json`
    : `${dataFile}.wishlist.json`;
}

// Loose objects at every level: a field not listed here is kept in the parsed value, so the next
// save writes it back. This lists the fields of Wishlist, Wish and WishAnswer (domain/wishlist.ts).
const AnswerSchema = z.looseObject({
  adId: z.string(),
  itemIds: z.array(z.string()),
  checkedAt: z.string(),
});

const WishSchema = z.looseObject({
  id: z.string(),
  text: z.string(),
  addedAt: z.string(),
  answer: AnswerSchema.nullable(),
});

const FileSchema = z.looseObject({
  version: z.literal(1),
  wishes: z.array(WishSchema),
  startedAgainAt: z.string(),
  gaveUpAdId: z.string(),
});

export class WishlistFileStore implements WishlistStore {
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

  async load(): Promise<{ list: Wishlist; startedAgain: boolean }> {
    let text: string;
    try {
      text = await readFile(this.filePath, 'utf8');
    } catch (error) {
      // No file yet is a new household. Any other read error means a file may be there that this
      // code cannot see, so it is neither renamed nor written over.
      if (errorCode(error) === 'ENOENT') return { list: EMPTY_WISHLIST, startedAgain: false };
      throw new WishlistUnreadableError(errorCode(error) ?? 'unknown', { cause: error });
    }

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return this.setAside('it is not valid JSON');
    }

    // A newer version of the app wrote this file. Its shape is not known here, so it is left alone.
    if (hasNewerVersion(json)) throw new WishlistUnreadableError('newer_version');

    const parsed = FileSchema.safeParse(json);
    if (!parsed.success) return this.setAside('it is not a version 1 wishlist file');
    // The version belongs to the file, not to the list: save() writes it back.
    const list: Partial<typeof parsed.data> = { ...parsed.data };
    delete list.version;
    return { list: list as Wishlist, startedAgain: false };
  }

  async save(list: Wishlist): Promise<void> {
    const text = `${JSON.stringify({ version: 1, ...list }, null, 2)}\n`;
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
   * Renames the damaged file out of the way, so the next save does not destroy it, and starts
   * again with an empty list. The line names the file and the kind of problem, never what the file
   * says. If the rename fails the file stays where it is and the load fails like any unreadable file.
   */
  private async setAside(reason: string): Promise<{ list: Wishlist; startedAgain: boolean }> {
    const asideName = `${this.filePath}.unreadable-${Date.now()}`;
    try {
      await renameWithRetry(this.renameFile, this.sleep, this.filePath, asideName);
    } catch (error) {
      throw new WishlistUnreadableError(errorCode(error) ?? 'unknown', { cause: error });
    }
    this.log(`The wishlist file ${path.basename(this.filePath)} was set aside because ${reason}.`);
    return { list: EMPTY_WISHLIST, startedAgain: true };
  }
}

/** True for a JSON object whose version is a number above 1. */
function hasNewerVersion(json: unknown): boolean {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return false;
  const version = (json as { version?: unknown }).version;
  return typeof version === 'number' && version > 1;
}
