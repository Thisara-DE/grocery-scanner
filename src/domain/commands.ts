// The commands the app accepts, as Zod schemas. This file only describes what a valid command
// looks like; what a command does to the pantry is decided later (Task 5).
//
// Error messages are plain English because the web form shows them to the household.

import { z } from 'zod';
import { MAX_SCAN_LENGTH } from './barcode';
import { DATE_KIND_VALUES, DATE_PRECISION_VALUES, type DatePrecision } from './gs1';

// --- Small building blocks -------------------------------------------------------------------

/** The message for a value that is missing or has the wrong type (for example a number as text). */
function missingOrWrongType(label: string): (issue: { input?: unknown }) => string {
  return (issue) => (issue.input === undefined ? `${label} is required` : `${label} must be text`);
}

/** Required text: trimmed, then 1 to `maxLength` characters. Too long is an error, never cut. */
function requiredText(label: string, maxLength: number) {
  return z
    .string({ error: missingOrWrongType(label) })
    .trim()
    .min(1, `${label} is required`)
    .max(maxLength, `${label} must be ${maxLength} characters or fewer`);
}

/** Optional text: trimmed, up to `maxLength` characters. An empty string means "not known". */
function optionalText(label: string, maxLength: number) {
  return z
    .string({ error: missingOrWrongType(label) })
    .trim()
    .max(maxLength, `${label} must be ${maxLength} characters or fewer`)
    .optional();
}

/**
 * Text that came from a scanner. It is data, so it is kept exactly as received: no trimming
 * (a scanner may end its text with a line break, and the host decides what that means). It must
 * still contain something other than spaces.
 */
function scannedText(label: string, maxLength: number) {
  return z
    .string({ error: missingOrWrongType(label) })
    .max(maxLength, `${label} must be ${maxLength} characters or fewer`)
    .refine((text) => text.trim().length > 0, `${label} is required`);
}

// How a scan was read, kept with the scan so a later look can tell a camera read from typed text.
export const SCAN_PROFILES = ['camera_builtin', 'camera_library', 'keyboard'] as const;
export type ScanProfile = (typeof SCAN_PROFILES)[number];

const scanProfileSchema = z.enum(SCAN_PROFILES, { error: 'Unknown scan source' });

function wholeNumber(label: string, min: number, max: number) {
  const message = `${label} must be a whole number from ${min} to ${max}`;
  return z.number({ error: message }).int(message).min(min, message).max(max, message);
}

function positiveNumber(label: string) {
  const message = `${label} must be a number greater than 0`;
  return z.number({ error: message }).positive(message);
}

// An id made by this app, or by an earlier session of it.
const idSchema = (label: string) => requiredText(label, 80);

const operationIdSchema = z.uuid({ error: 'Operation id must be a valid UUID' });

// --- Dates -----------------------------------------------------------------------------------

const MIN_YEAR = 1990;
const MAX_YEAR = 2100;

// The text a date must have for each precision, and an example to show in the error.
const DATE_PATTERNS: Record<DatePrecision, { pattern: RegExp; example: string }> = {
  year: { pattern: /^(\d{4})$/, example: '2027' },
  month: { pattern: /^(\d{4})-(\d{2})$/, example: '2027-06' },
  day: { pattern: /^(\d{4})-(\d{2})-(\d{2})$/, example: '2027-06-30' },
};

function daysInMonth(year: number, month: number): number {
  // Day 0 of the next month is the last day of this one (and Date knows leap years).
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** What is wrong with `text` as a date of this precision, or null when it is fine. */
function dateProblem(precision: DatePrecision, text: string): string | null {
  const { pattern, example } = DATE_PATTERNS[precision];
  const match = pattern.exec(text);
  if (!match) return `For a ${precision} date, write it like ${example}`;

  const year = Number(match[1]);
  if (year < MIN_YEAR || year > MAX_YEAR) {
    return `The year must be between ${MIN_YEAR} and ${MAX_YEAR}`;
  }

  // A year alone has nothing more to check; otherwise check the month, and the day if given.
  if (match[2] !== undefined) {
    const month = Number(match[2]);
    const day = match[3] === undefined ? 1 : Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
      return 'That date does not exist on the calendar';
    }
  }
  return null;
}

export const DateInputSchema = z
  .strictObject({
    dateKind: z.enum(DATE_KIND_VALUES, { error: 'Choose what kind of date this is' }),
    precision: z.enum(DATE_PRECISION_VALUES, { error: 'Choose year, month or day' }),
    normalizedDate: z.string({ error: missingOrWrongType('Date') }).trim(),
    rawLabelText: optionalText('Label text', 100),
    rawEncodedValue: optionalText('Barcode date', 20),
    sourceType: z.enum(['barcode', 'manual_label'], { error: 'Choose where the date came from' }),
  })
  // The date can only be checked once the precision is known, so this looks at both fields.
  .superRefine((date, context) => {
    const problem = dateProblem(date.precision, date.normalizedDate);
    if (problem) context.addIssue({ code: 'custom', message: problem, path: ['normalizedDate'] });
  });

/** A purchase date: always a day, with the same calendar checks as a label date. */
const purchaseDateSchema = z
  .string({ error: missingOrWrongType('Purchase date') })
  .trim()
  .superRefine((text, context) => {
    const problem = dateProblem('day', text);
    if (problem) context.addIssue({ code: 'custom', message: problem });
  })
  .optional();

// --- Products --------------------------------------------------------------------------------

const unitSchema = (label: string) =>
  z.enum(['g', 'kg', 'oz', 'lb', 'ml', 'l', 'fl_oz', 'count'], {
    error: `${label} must be g, kg, oz, lb, ml, l, fl_oz or count`,
  });

// Product ingredients text (from Open Food Facts) is long but bounded. The schema refuses longer
// text rather than cutting it, so callers must cut looked-up text to this length first.
export const MAX_INGREDIENTS_LENGTH = 4000;

export const NewProductSchema = z.strictObject({
  name: requiredText('Name', 120),
  brand: optionalText('Brand', 80),
  variant: optionalText('Variant', 80),
  category: optionalText('Category', 60),
  foodForm: optionalText('Food form', 40),
  // Only a new product carries it: it comes from a lookup, not from a person editing details.
  ingredientsText: optionalText('Ingredients', MAX_INGREDIENTS_LENGTH),
  netQuantity: positiveNumber('Net quantity').optional(),
  netUnit: unitSchema('Net unit').optional(),
  drainedQuantity: positiveNumber('Drained quantity').optional(),
  drainedUnit: unitSchema('Drained unit').optional(),
  unitsPerPack: wholeNumber('Units per pack', 1, 999).optional(),
  // A barcode is scanned text, so it is kept exactly as received.
  barcode: scannedText('Barcode', MAX_SCAN_LENGTH).optional(),
  sourceType: z
    .enum(['manual_label', 'product_database'], { error: 'Choose where the details came from' })
    .optional(),
  sourceRef: optionalText('Source reference', 200),
});

// Either an existing product or the details of a new one, never both and never neither.
// (strictObject rejects the second key, and a missing key fails the same way.)
const productChoiceSchema = z.union(
  [
    z.strictObject({ productId: idSchema('Product id') }),
    z.strictObject({ newProduct: NewProductSchema }),
  ],
  { error: 'Choose an existing product or enter a new one, not both' },
);

// --- Commands --------------------------------------------------------------------------------

export const AddCommandSchema = z
  .strictObject({
    action: z.literal('add'),
    operationId: operationIdSchema,
    mode: z.enum(['purchase', 'initial_count'], {
      error: 'Choose whether this is a purchase or an initial count',
    }),
    product: productChoiceSchema,
    quantity: wholeNumber('Quantity', 1, 999),
    location: requiredText('Location', 60),
    manufacturerLot: optionalText('Lot', 40),
    serial: optionalText('Serial number', 40),
    purchaseDate: purchaseDateSchema,
    retailer: optionalText('Retailer', 60),
    dates: z
      .array(DateInputSchema, { error: 'Dates must be a list' })
      .max(6, 'Add at most 6 dates'),
    scans: z
      .array(scannedText('Scan', MAX_SCAN_LENGTH), { error: 'Scans must be a list' })
      .max(4, 'Add at most 4 scans'),
    // How the scans were read; applies to every scan of this add. Optional so old journals replay.
    scanProfile: scanProfileSchema.optional(),
  })
  // A serial number names one single item, so there cannot be several of it.
  .superRefine((command, context) => {
    const hasSerial = command.serial !== undefined && command.serial !== '';
    if (hasSerial && command.quantity !== 1) {
      context.addIssue({
        code: 'custom',
        message: 'An item with a serial number must have a quantity of 1',
        path: ['serial'],
      });
    }
  });

export const UseCommandSchema = z.strictObject({
  action: z.literal('use'),
  operationId: operationIdSchema,
  stockId: idSchema('Stock id'),
  quantity: wholeNumber('Quantity', 1, 999),
  reason: z.enum(['used', 'discarded', 'donated'], {
    error: 'Choose whether it was used, discarded or donated',
  }),
  // The barcode that led to this use, when one was scanned. Optional so old journals replay.
  scan: z
    .strictObject({
      raw: scannedText('Scan', MAX_SCAN_LENGTH),
      profile: scanProfileSchema,
    })
    .optional(),
});

export const RecountCommandSchema = z.strictObject({
  action: z.literal('recount'),
  operationId: operationIdSchema,
  stockId: idSchema('Stock id'),
  countedQuantity: wholeNumber('Counted quantity', 0, 999),
});

export const UndoCommandSchema = z.strictObject({
  action: z.literal('undo'),
  operationId: operationIdSchema,
  targetOperationId: z.uuid({ error: 'Target operation id must be a valid UUID' }),
});

export const AttachScanCommandSchema = z.strictObject({
  action: z.literal('attach_scan'),
  operationId: operationIdSchema,
  stockId: idSchema('Stock id'),
  raw: scannedText('Scan', MAX_SCAN_LENGTH),
});

// A scan that changed nothing (no product matched, or nothing was left to take). It is still
// recorded, so the journal shows what the camera read. It belongs to no stock row.
export const NoteScanCommandSchema = z.strictObject({
  action: z.literal('note_scan'),
  operationId: operationIdSchema,
  raw: scannedText('Scan', MAX_SCAN_LENGTH),
  profile: scanProfileSchema,
});

export const UpdateProductCommandSchema = z.strictObject({
  action: z.literal('update_product'),
  operationId: operationIdSchema,
  productId: idSchema('Product id'),
  // Any product detail can change except the barcode and the ingredients, and at least one must.
  changes: NewProductSchema.omit({ barcode: true, ingredientsText: true })
    .partial()
    .superRefine((changes, context) => {
      if (!Object.values(changes).some((value) => value !== undefined)) {
        context.addIssue({ code: 'custom', message: 'Change at least one product detail' });
      }
    }),
});

// A product's type ("category"). Claude sets it from the product text (derived_estimate); a person
// sets it by choosing one (household_action), and a person's choice is never overwritten by Claude.
export const SetCategoryCommandSchema = z.strictObject({
  action: z.literal('set_category'),
  operationId: operationIdSchema,
  productId: idSchema('Product id'),
  category: requiredText('Type', 60),
  source: z.enum(['derived_estimate', 'household_action'], { error: 'Choose who set the type' }),
});

// Empties the type of one product (whoever set it), or of every product Claude sorted.
export const ClearCategoryCommandSchema = z.strictObject({
  action: z.literal('clear_category'),
  operationId: operationIdSchema,
  target: z.union(
    [
      z.strictObject({ productId: idSchema('Product id') }),
      z.strictObject({ allSortedByClaude: z.literal(true) }),
    ],
    { error: 'Choose one product or every type Claude set' },
  ),
});

export const CommandSchema = z.discriminatedUnion(
  'action',
  [
    AddCommandSchema,
    UseCommandSchema,
    RecountCommandSchema,
    UndoCommandSchema,
    AttachScanCommandSchema,
    NoteScanCommandSchema,
    UpdateProductCommandSchema,
    SetCategoryCommandSchema,
    ClearCategoryCommandSchema,
  ],
  { error: 'Unknown action' },
);

export type Command = z.infer<typeof CommandSchema>;
