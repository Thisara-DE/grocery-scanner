// What the add-groceries page holds for the item being entered, and the plain functions that
// start it from a lookup, attach more scans, turn it into an add command and say which field a
// problem belongs to. No React in here, so it can be read (and tested) on its own.

import type { z } from 'zod';
import { readBarcode, type BarcodeReading } from '../domain/barcode';
import {
  CommandSchema,
  MAX_INGREDIENTS_LENGTH,
  NewProductSchema,
  type Command,
  type ScanProfile,
} from '../domain/commands';
import { MESSAGE_CHOOSE_PLACE, placeFor } from '../domain/places';
import type { LookupResult } from '../server/lookup';
import { draftFromBarcodeDate, toDateInput, type DateDraft } from './dateDraft';
import { describeDate } from './dates';
import { messageFor } from './messages';

export type AddCommand = Extract<Command, { action: 'add' }>;
export type AddMode = AddCommand['mode'];

/** The units a product size can use, read from the schema so the two lists cannot drift. */
export const NET_UNITS = NewProductSchema.shape.netUnit.unwrap().options;
export type NetUnit = (typeof NET_UNITS)[number];

/** The schema allows at most 4 scans on one item. */
export const MAX_SCANS = 4;

export const NOTICE_DIFFERENT_PRODUCT = 'Finish or clear this item first';
export const NOTICE_TOO_MANY = 'No more barcodes can be attached to this item';
export const NOTICE_FIRST_SCAN = 'Barcode attached';
export const NOTICE_ATTACHED = 'Second barcode attached';
export const NOTICE_SAVING = 'Saving, scan again in a moment';
export const NOTICE_BUSY = 'Still looking up the last barcode';
export const MESSAGE_NEEDS_DATE = 'Add a printed date or tick No readable date';

const FROM_CATALOG_NOTE = 'From Open Food Facts. Check against the label.';

/** Why the product fields are empty, one line, for each lookup outcome that found nothing. */
const REASONS = {
  not_found: 'Not found in Open Food Facts',
  not_attempted: 'This code is not a standard product barcode',
  unavailable: 'The product catalog could not be reached',
} as const;

export type ProductDraft =
  | { kind: 'household'; productId: string; name: string }
  | {
      kind: 'new';
      name: string;
      brand: string;
      sizeNumber: string;
      sizeUnit: NetUnit;
      sourceType: 'manual_label' | 'product_database';
      sourceRef: string;
      /** From the catalog lookup, '' for a hand-typed product. The person never sees or edits it. */
      ingredientsText: string;
      /** One-line notes to show above the fields: where they came from, or why they are empty. */
      notes: string[];
    };

export interface EntryDraft {
  /** One id for every attempt to save this item, so a retry can never add it twice. */
  operationId: string;
  /** Exactly what was scanned, in order. The first one named the product. */
  scans: string[];
  /** The product number of the first scan, used to tell a different product from a second code. */
  gtin14: string | null;
  /** Which reader made the first scan; every scan of the item is saved with it. Unset with no scans. */
  scanProfile?: ScanProfile;
  product: ProductDraft;
  quantity: string;
  lot: string;
  lotNeedsCheck: boolean;
  purchaseDate: string;
  dates: DateDraft[];
  /** "No readable date": the person says the label has no date to record. */
  noDate: boolean;
}

function isNetUnit(value: string): value is NetUnit {
  return (NET_UNITS as readonly string[]).includes(value);
}

function hasGtin(reading: BarcodeReading): reading is BarcodeReading & { gtin14: string } {
  return reading.gtin14 !== null && reading.gtin14 !== '';
}

function productFrom(result: LookupResult | null, notes: string[]): ProductDraft {
  if (result?.status === 'household' && result.product !== null) {
    return { kind: 'household', productId: result.product.product_id, name: result.product.name };
  }

  const found = result?.status === 'catalog' ? result.suggestion : null;
  if (found !== null) {
    // A size the catalog gave in a unit we do not know is left out, not guessed at.
    const unit = isNetUnit(found.net_unit) ? found.net_unit : null;
    const hasSize = found.net_quantity !== null && unit !== null;
    return {
      kind: 'new',
      name: found.name,
      brand: found.brand,
      sizeNumber: hasSize ? String(found.net_quantity) : '',
      sizeUnit: unit ?? 'g',
      sourceType: 'product_database',
      sourceRef: found.source_ref,
      // The command schema refuses text over the limit, so a long catalog text is cut here, not
      // allowed to make the whole add fail.
      ingredientsText: found.ingredients_text.slice(0, MAX_INGREDIENTS_LENGTH),
      notes: [FROM_CATALOG_NOTE],
    };
  }

  return {
    kind: 'new',
    name: '',
    brand: '',
    sizeNumber: '',
    sizeUnit: 'g',
    sourceType: 'manual_label',
    sourceRef: '',
    ingredientsText: '',
    notes,
  };
}

/**
 * Opens an item from its first scan. `result` is null when the lookup itself failed (the
 * request never got an answer); the scan is then read here, and `errorCode` says why. `profile`
 * is the reader the scan came from; a typed code or a keyboard scanner is 'keyboard'.
 */
export function startEntry(args: {
  operationId: string;
  raw: string;
  result: LookupResult | null;
  errorCode?: string;
  profile?: ScanProfile;
}): EntryDraft {
  const { operationId, raw, result, errorCode, profile = 'keyboard' } = args;
  const reading = result?.reading ?? readBarcode(raw);

  const notes: string[] = [];
  if (result === null) notes.push(REASONS.unavailable, messageFor(errorCode ?? ''));
  else if (result.status === 'not_found') notes.push(REASONS.not_found);
  else if (result.status === 'not_attempted') notes.push(REASONS.not_attempted);
  else if (result.status === 'unavailable') notes.push(REASONS.unavailable);

  return {
    operationId,
    scans: [raw],
    gtin14: hasGtin(reading) ? reading.gtin14 : null,
    scanProfile: profile,
    product: productFrom(result, notes),
    quantity: '1',
    lot: reading.lot?.value ?? '',
    lotNeedsCheck: reading.lot?.status === 'ambiguous',
    purchaseDate: '',
    dates: reading.dates.map(draftFromBarcodeDate),
    noDate: false,
  };
}

/**
 * Opens an item the person types by hand, with no barcode yet: empty product fields, no scans.
 * A scan made while it is open becomes its first scan (see addScan).
 */
export function startManualEntry(operationId: string): EntryDraft {
  return {
    operationId,
    scans: [],
    gtin14: null,
    product: productFrom(null, []),
    quantity: '1',
    lot: '',
    lotNeedsCheck: false,
    purchaseDate: '',
    dates: [],
    noDate: false,
  };
}

/**
 * Adds a scan to the open item, unless it is a different product or the list is full. Nothing is
 * looked up and nothing the person typed is replaced. On an item with no scans yet, this scan
 * becomes the first one, and so the barcode of the product and the source of the item's profile.
 */
export function addScan(
  entry: EntryDraft,
  raw: string,
  profile: ScanProfile = 'keyboard',
): { entry: EntryDraft; notice: string } {
  const reading = readBarcode(raw);
  if (hasGtin(reading) && entry.gtin14 !== null && reading.gtin14 !== entry.gtin14) {
    return { entry, notice: NOTICE_DIFFERENT_PRODUCT };
  }
  if (entry.scans.length >= MAX_SCANS) return { entry, notice: NOTICE_TOO_MANY };
  if (entry.scans.length === 0) {
    const gtin14 = hasGtin(reading) ? reading.gtin14 : null;
    return {
      entry: { ...entry, scans: [raw], gtin14, scanProfile: profile },
      notice: NOTICE_FIRST_SCAN,
    };
  }
  return { entry: { ...entry, scans: [...entry.scans, raw] }, notice: NOTICE_ATTACHED };
}

// --- Checking and saving ---------------------------------------------------------------------

/** Where a problem is shown. Every key but `dateRows` holds one message. */
export interface FieldErrors {
  name?: string;
  brand?: string;
  size?: string;
  quantity?: string;
  location?: string;
  lot?: string;
  purchaseDate?: string;
  dates?: string;
  /** Messages for single date rows, by row number. */
  dateRows: Record<number, string>;
  /** Problems that belong to no field on the screen. */
  other: string[];
}

type Issue = z.core.$ZodIssue;

function newProductField(key: PropertyKey | undefined): 'name' | 'brand' | 'size' | null {
  if (key === 'name' || key === 'brand') return key;
  return key === 'netQuantity' || key === 'netUnit' ? 'size' : null;
}

/** Sorts the schema's issues by field. The first message for a field is the one shown. */
export function fieldErrorsFrom(issues: readonly Issue[]): FieldErrors {
  const errors: FieldErrors = { dateRows: {}, other: [] };
  const show = (field: Exclude<keyof FieldErrors, 'dateRows' | 'other'>, message: string) => {
    errors[field] ??= message;
  };

  for (const { path, message } of issues) {
    const [first, second, third] = path;
    if (first === 'quantity' || first === 'location' || first === 'purchaseDate') {
      show(first, message);
    } else if (first === 'manufacturerLot') {
      show('lot', message);
    } else if (first === 'product' && second === 'newProduct') {
      const field = newProductField(third);
      if (field === null) errors.other.push(message);
      else show(field, message);
    } else if (first === 'dates' && typeof second === 'number') {
      errors.dateRows[second] ??= message;
    } else if (first === 'dates') {
      show('dates', message);
    } else {
      errors.other.push(message);
    }
  }
  return errors;
}

export function hasErrors(errors: FieldErrors): boolean {
  const { dateRows, other, ...fields } = errors;
  return (
    other.length > 0 ||
    Object.keys(dateRows).length > 0 ||
    Object.values(fields).some((message) => message !== undefined)
  );
}

/** The add command for `entry`, as plain data, before the schema has looked at it. */
function addCommandInput(entry: EntryDraft, mode: AddMode, location: string) {
  const { product } = entry;
  const productChoice =
    product.kind === 'household'
      ? { productId: product.productId }
      : {
          newProduct: {
            name: product.name,
            ...(product.brand.trim() === '' ? {} : { brand: product.brand }),
            ...(product.sizeNumber.trim() === ''
              ? {}
              : { netQuantity: Number(product.sizeNumber), netUnit: product.sizeUnit }),
            // The first scan names the product. It is stored as scanned, never cleaned up.
            ...(entry.scans[0] === undefined ? {} : { barcode: entry.scans[0] }),
            sourceType: product.sourceType,
            ...(product.sourceRef === '' ? {} : { sourceRef: product.sourceRef }),
            ...(product.ingredientsText === '' ? {} : { ingredientsText: product.ingredientsText }),
          },
        };

  return {
    action: 'add',
    operationId: entry.operationId,
    mode,
    product: productChoice,
    quantity: Number(entry.quantity),
    location,
    ...(entry.lot.trim() === '' ? {} : { manufacturerLot: entry.lot }),
    // The schema rejects an empty purchase date, so a blank one is left out, not sent as ''.
    ...(mode === 'purchase' && entry.purchaseDate !== ''
      ? { purchaseDate: entry.purchaseDate }
      : {}),
    dates: entry.dates.map(toDateInput),
    scans: entry.scans,
    // One profile for the whole item, from its first scan; an item with no barcode has none.
    ...(entry.scanProfile === undefined ? {} : { scanProfile: entry.scanProfile }),
  };
}

export type Checked = { ok: true; command: AddCommand } | { ok: false; errors: FieldErrors };

/** Runs the real command schema over the item. Either a command that is safe to send, or messages. */
export function checkEntry(entry: EntryDraft, mode: AddMode, location: string): Checked {
  const parsed = CommandSchema.safeParse(addCommandInput(entry, mode, location));
  const errors = parsed.success ? fieldErrorsFrom([]) : fieldErrorsFrom(parsed.error.issues);
  if (entry.dates.length === 0 && !entry.noDate) errors.dates = MESSAGE_NEEDS_DATE;
  // The schema takes any place, so older journal entries still replay; new stock must go to
  // a house place, which the server checks too.
  if (placeFor(location) === null) errors.location = MESSAGE_CHOOSE_PLACE;

  if (parsed.success && parsed.data.action === 'add' && !hasErrors(errors)) {
    return { ok: true, command: parsed.data };
  }
  return { ok: false, errors };
}

/** "Saved: 3 x Chickpeas, Best before Jun 2027" for the command that was just saved. */
export function savedMessage(entry: EntryDraft, command: AddCommand): string {
  const dates = command.dates.map((date) =>
    describeDate(date.dateKind, date.normalizedDate, date.precision),
  );
  const name = entry.product.kind === 'household' ? entry.product.name : entry.product.name.trim();
  return `Saved: ${command.quantity} x ${name}, ${dates.length > 0 ? dates.join(', ') : 'no date recorded'}`;
}
