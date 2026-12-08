// GS1 element strings (the text a scanner sends for GS1-128, DataMatrix, GS1 QR ...) and
// GS1 Digital Link URLs. Nothing here opens or fetches a URL; it only reads text.

import { isValidCheckDigit, type ParseStatus } from './barcode';

// The lists are the source of truth; the command schemas build their Zod enums from them,
// so a new value is added in one place only.
export const DATE_KIND_VALUES = [
  'manufactured',
  'packed',
  'best_before',
  'sell_by',
  'use_by',
  'expiry',
  'use_by_or_expiry',
  'other',
] as const;
export type DateKind = (typeof DATE_KIND_VALUES)[number];
export const DATE_PRECISION_VALUES = ['day', 'month', 'year'] as const;
export type DatePrecision = (typeof DATE_PRECISION_VALUES)[number];
export interface Gs1Element {
  ai: string;
  raw_value: string;
  status: 'parsed' | 'ambiguous' | 'invalid';
}
export interface Gs1Field {
  value: string;
  status: 'parsed' | 'ambiguous';
}
export interface Gs1Date {
  date_kind: DateKind;
  raw_encoded_value: string;
  normalized_date: string; // 'YYYY-MM-DD', or 'YYYY-MM' when the day is 00
  // GS1 dates always carry at least a month, so this never needs 'year' (unlike DatePrecision).
  precision: 'day' | 'month';
}
export interface ReadOptions {
  referenceYear?: number; // the year used to pick a century; default: the current UTC year
  separatorTrusted?: boolean; // the scanner keeps GS characters; default: false
}
export interface Gs1Parse {
  gtin14: string | null; // AI 01, only when its check digit is valid
  parse_status: ParseStatus;
  elements: Gs1Element[]; // every element read, in order
  lot: Gs1Field | null; // AI 10
  serial: Gs1Field | null; // AI 21
  dates: Gs1Date[];
}

/** The group separator (FNC1 in a barcode) that ends a variable-length element. */
const GS = '\x1d';

// The scanner's note about which symbology it read, not data. Only these mean GS1 data:
// GS1-128 (]C1), GS1 DataBar/EAN.UCC composite (]e0), GS1 DataMatrix (]d2), GS1 QR (]Q3) and
// GS1 DotCode (]J1). Other identifiers, such as ]E0 (EAN-13) or ]Q1 (plain QR), are not GS1.
export const GS1_SYMBOLOGY_IDENTIFIER = /^\](?:C1|e0|d2|Q3|J1)/;

/**
 * True when scanner text is shaped like a GS1 element string: it starts with a GS1 symbology
 * identifier, contains a GS, or starts with AI 01 and a full 14-digit GTIN.
 */
export function looksLikeElementString(text: string): boolean {
  return GS1_SYMBOLOGY_IDENTIFIER.test(text) || text.includes(GS) || /^01\d{14}/.test(text);
}

interface AiDefinition {
  ai: string;
  length?: number; // fixed-length elements only
  maxLength?: number; // variable-length elements only
  numeric: boolean;
  dateKind?: DateKind;
}

// Fixed-length AIs. The AI itself is a 2-digit prefix here; the weight and other ranges
// below are matched by pattern.
const FIXED_LENGTH: Record<string, number> = {
  '00': 18,
  '01': 14,
  '02': 14,
  '11': 6,
  '12': 6,
  '13': 6,
  '15': 6,
  '16': 6,
  '17': 6,
  '20': 2,
};
const DATE_KINDS: Record<string, DateKind> = {
  '11': 'manufactured',
  '13': 'packed',
  '15': 'best_before',
  '16': 'sell_by',
  '17': 'use_by_or_expiry',
};
// Variable-length AIs end at a GS or at the end of the message.
const VARIABLE_LENGTH: Record<string, { maxLength: number; numeric: boolean }> = {
  '10': { maxLength: 20, numeric: false },
  '21': { maxLength: 20, numeric: false },
  '30': { maxLength: 8, numeric: true },
  '37': { maxLength: 8, numeric: true },
  '422': { maxLength: 3, numeric: true },
};

/** The definition of one exact AI such as '17' or '3103', or null when it is not supported. */
function definitionFor(ai: string): AiDefinition | null {
  const fixedLength = FIXED_LENGTH[ai];
  if (fixedLength !== undefined) {
    return { ai, length: fixedLength, numeric: true, dateKind: DATE_KINDS[ai] };
  }
  // 310n-369n: weights, lengths, areas and volumes, each a 6-digit number.
  if (/^3[1-6]\d\d$/.test(ai)) return { ai, length: 6, numeric: true };
  // 410-416: location numbers (GLNs).
  if (/^41[0-6]$/.test(ai)) return { ai, length: 13, numeric: true };

  const variable = VARIABLE_LENGTH[ai];
  if (variable) return { ai, ...variable };
  // 392n: price; 393n: price with a 3-digit currency code in front.
  if (/^392\d$/.test(ai)) return { ai, maxLength: 15, numeric: true };
  if (/^393\d$/.test(ai)) return { ai, maxLength: 18, numeric: true };
  return null;
}

/** Reads the AI that starts at `position`. No supported AI is the start of another. */
function findAi(text: string, position: number): AiDefinition | null {
  for (const aiLength of [2, 3, 4]) {
    const definition = definitionFor(text.slice(position, position + aiLength));
    if (definition) return definition;
  }
  return null;
}

/**
 * Turns a GS1 date (YYMMDD) into 'YYYY-MM-DD', or 'YYYY-MM' when the day is 00.
 * Returns null for anything that is not a real date. The two-digit year is placed within
 * 50 years of `referenceYear`: 51 or more ahead means last century, 50 or more behind
 * means next century.
 */
export function gs1DateToNormalized(yymmdd: string, referenceYear: number): string | null {
  if (!/^\d{6}$/.test(yymmdd) || !Number.isInteger(referenceYear)) return null;

  const yy = Number(yymmdd.slice(0, 2));
  const month = Number(yymmdd.slice(2, 4));
  const day = Number(yymmdd.slice(4, 6));

  let year = Math.floor(referenceYear / 100) * 100 + yy;
  const difference = yy - (referenceYear % 100);
  if (difference >= 51) year -= 100;
  else if (difference <= -50) year += 100;

  if (month < 1 || month > 12) return null;
  const yearText = String(year).padStart(4, '0');
  const monthText = yymmdd.slice(2, 4);
  if (day === 0) return `${yearText}-${monthText}`; // "no day": only the month is known
  if (day > daysInMonth(year, month)) return null;
  return `${yearText}-${monthText}-${yymmdd.slice(4, 6)}`;
}

function daysInMonth(year: number, month: number): number {
  // Day 0 of the next month is the last day of this one (and Date knows leap years).
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function resolveOptions(options: ReadOptions): {
  referenceYear: number;
  separatorTrusted: boolean;
} {
  const year = options.referenceYear;
  const usable = year !== undefined && Number.isInteger(year) && year >= 1000 && year <= 9899;
  return {
    referenceYear: usable ? year : new Date().getUTCFullYear(),
    separatorTrusted: options.separatorTrusted === true,
  };
}

/** Checks one value against its AI's rules. A value that is merely too long is ambiguous. */
function statusOf(
  definition: AiDefinition,
  value: string,
  referenceYear: number,
): Gs1Element['status'] {
  if (value.includes(GS)) return 'invalid';

  if (definition.length !== undefined) {
    if (value.length !== definition.length || !/^\d+$/.test(value)) return 'invalid';
    if (definition.ai === '01' && !isValidCheckDigit(value)) return 'invalid';
    if (definition.dateKind && gs1DateToNormalized(value, referenceYear) === null) return 'invalid';
    return 'parsed';
  }

  if (value.length === 0) return 'invalid';
  if (definition.numeric && !/^\d+$/.test(value)) return 'invalid';
  // Too long is a sign the message was split in the wrong place, so keep it, flagged.
  if (value.length > (definition.maxLength ?? Infinity)) return 'ambiguous';
  return 'parsed';
}

/** Builds the result from the elements read, whichever way they were found. */
function summarise(
  elements: Gs1Element[],
  stoppedAtUnknownAi: boolean,
  referenceYear: number,
): Gs1Parse {
  const gtinElement = elements.find((e) => e.ai === '01');
  const gtin14 = gtinElement?.status === 'parsed' ? gtinElement.raw_value : null;

  let parseStatus: ParseStatus = 'parsed';
  if (gtinElement?.status === 'invalid') parseStatus = 'invalid';
  else if (stoppedAtUnknownAi || elements.some((e) => e.status !== 'parsed')) {
    parseStatus = 'ambiguous';
  } else if (elements.length === 0) parseStatus = 'unparsed';

  const dates: Gs1Date[] = [];
  for (const element of elements) {
    const dateKind = definitionFor(element.ai)?.dateKind;
    if (!dateKind || element.status !== 'parsed') continue;
    const normalized = gs1DateToNormalized(element.raw_value, referenceYear);
    if (normalized === null) continue;
    dates.push({
      date_kind: dateKind,
      raw_encoded_value: element.raw_value,
      normalized_date: normalized,
      precision: normalized.length === 7 ? 'month' : 'day',
    });
  }

  return {
    gtin14,
    parse_status: parseStatus,
    elements,
    lot: fieldFor(elements, '10'),
    serial: fieldFor(elements, '21'),
    dates,
  };
}

// The first element with this AI, unless it is invalid (an invalid value is not a value).
function fieldFor(elements: Gs1Element[], ai: string): Gs1Field | null {
  const element = elements.find((e) => e.ai === ai);
  if (!element || element.status === 'invalid') return null;
  return { value: element.raw_value, status: element.status };
}

/**
 * Reads the text a scanner sends for a GS1 element string, such as
 * `]d2` + `01` + GTIN + `10` + lot + GS + `17` + date.
 * Never throws; anything it cannot read shows up as an `invalid` or `ambiguous` status.
 */
export function parseElementString(text: string, options: ReadOptions = {}): Gs1Parse {
  const { referenceYear, separatorTrusted } = resolveOptions(options);

  const body = text.replace(GS1_SYMBOLOGY_IDENTIFIER, '');
  const messageHasSeparator = body.includes(GS);
  const elements: Gs1Element[] = [];
  let stoppedAtUnknownAi = false;

  let position = 0;
  while (position < body.length) {
    if (body[position] === GS) {
      position++; // an extra separator carries no data
      continue;
    }

    const definition = findAi(body, position);
    if (!definition) {
      // Without knowing its length we cannot tell where this element ends, so stop.
      stoppedAtUnknownAi = true;
      break;
    }

    const valueStart = position + definition.ai.length;
    let valueEnd: number;
    let endedByGs = false;
    if (definition.length !== undefined) {
      valueEnd = valueStart + definition.length;
    } else {
      const separatorAt = body.indexOf(GS, valueStart);
      endedByGs = separatorAt !== -1;
      valueEnd = endedByGs ? separatorAt : body.length;
    }

    const value = body.slice(valueStart, valueEnd);
    let status = statusOf(definition, value, referenceYear);
    // A variable-length value that simply ran out of text may have lost its GS, and with it
    // the end of the value, unless this scanner is known to keep GS characters.
    const runsToEnd = definition.length === undefined && !endedByGs;
    if (status === 'parsed' && runsToEnd && !messageHasSeparator && !separatorTrusted) {
      status = 'ambiguous';
    }

    elements.push({ ai: definition.ai, raw_value: value, status });
    position = valueEnd;
  }

  return summarise(elements, stoppedAtUnknownAi, referenceYear);
}

/**
 * Reads a GS1 Digital Link such as `https://example.com/01/<gtin>/10/<lot>?17=<date>`.
 * Returns null unless the path has a `/01/<digits>` segment. The URL is only read as text,
 * never fetched. The URL delimits every value, so none is ambiguous for lack of a separator.
 */
export function parseDigitalLink(url: string, options: ReadOptions = {}): Gs1Parse | null {
  const { referenceYear } = resolveOptions(options);

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  const segments = parsed.pathname.split('/');
  const keyIndex = segments.findIndex(
    (segment, i) => segment === '01' && /^\d+$/.test(segments[i + 1] ?? ''),
  );
  if (keyIndex === -1) return null;

  const elements: Gs1Element[] = [];
  let stoppedAtUnknownAi = false;
  const addElement = (ai: string, written: string, decoded: string | null) => {
    const definition = definitionFor(ai);
    if (!definition) {
      stoppedAtUnknownAi = true;
      return;
    }
    // A value that cannot be percent-decoded is kept as written, flagged invalid.
    elements.push(
      decoded === null
        ? { ai, raw_value: written, status: 'invalid' }
        : { ai, raw_value: decoded, status: statusOf(definition, decoded, referenceYear) },
    );
  };

  // Path: /01/<gtin>, then qualifier pairs such as /10/<lot> and /21/<serial>.
  const pathParts = segments.slice(keyIndex);
  if (pathParts[pathParts.length - 1] === '') pathParts.pop(); // a trailing slash
  for (let i = 0; i < pathParts.length && !stoppedAtUnknownAi; i += 2) {
    const ai = pathParts[i] ?? '';
    const value = pathParts[i + 1];
    if (value === undefined) {
      stoppedAtUnknownAi = true; // a key with no value
    } else {
      addElement(ai, value, safeDecode(value));
    }
  }

  // Query: numeric keys are AIs (`?17=270630`); other keys such as utm_source are not ours.
  for (const [key, value] of parsed.searchParams) {
    if (/^\d+$/.test(key)) addElement(key, value, value);
  }

  return summarise(elements, stoppedAtUnknownAi, referenceYear);
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}
