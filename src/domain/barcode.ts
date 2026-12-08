import {
  GS1_SYMBOLOGY_IDENTIFIER,
  looksLikeElementString,
  parseDigitalLink,
  parseElementString,
  type Gs1Date,
  type Gs1Element,
  type Gs1Field,
  type Gs1Parse,
  type ReadOptions,
} from './gs1';

export type BarcodeSyntax =
  | 'upc_a'
  | 'upc_e'
  | 'ean_13'
  | 'ean_8'
  | 'gtin_14'
  | 'gs1_element_string'
  | 'gs1_digital_link'
  | 'url'
  | 'unknown';
export type BarcodeScope = 'global' | 'restricted' | 'unknown';
export type ParseStatus = 'parsed' | 'ambiguous' | 'invalid' | 'unparsed';

export interface BarcodeReading {
  raw: string; // exactly what the host received
  syntax: BarcodeSyntax;
  scope: BarcodeScope;
  gtin14: string | null; // only for scope 'global' with a valid check digit
  check_digit_valid: boolean | null;
  parse_status: ParseStatus;
  elements: Gs1Element[];
  lot: Gs1Field | null;
  serial: Gs1Field | null;
  dates: Gs1Date[];
}

// A scan longer than this is rejected, not truncated.
export const MAX_SCAN_LENGTH = 4096;

// Codes that start like this are for use inside one store or company, so the same
// number can mean different products elsewhere. They must never be matched globally.
const RESTRICTED_EAN13_PREFIX = /^(02|04|2)/;
const RESTRICTED_EAN8_PREFIX = /^[02]/;

// "]" + a letter + one more character: the AIM symbology identifier some scanners prepend.
const AIM_IDENTIFIER = /^\][A-Za-z][0-9A-Za-z]/;

/** Checks the GS1 mod-10 check digit (the last digit) of an 8, 12, 13 or 14 digit code. */
export function isValidCheckDigit(digits: string): boolean {
  if (!/^\d{2,}$/.test(digits)) return false;

  const body = digits.slice(0, -1);
  const checkDigit = Number(digits.slice(-1));

  // Working from the right of the body, digits are weighted 3, 1, 3, 1, ...
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const digit = Number(body[body.length - 1 - i]);
    sum += i % 2 === 0 ? digit * 3 : digit;
  }
  return (10 - (sum % 10)) % 10 === checkDigit;
}

/** Expands an 8-digit UPC-E into the 12-digit UPC-A it stands for. */
export function expandUpcE(upcE: string): string {
  if (!/^\d{8}$/.test(upcE)) {
    throw new RangeError('A UPC-E code must be exactly 8 digits.');
  }

  const numberSystem = upcE.slice(0, 1);
  const middle = upcE.slice(1, 7); // six digits that hold the squeezed manufacturer/product
  const checkDigit = upcE.slice(7);
  const last = middle.slice(5);

  // The last of the six digits says where the removed zeros go.
  if (last === '0' || last === '1' || last === '2') {
    return numberSystem + middle.slice(0, 2) + last + '0000' + middle.slice(2, 5) + checkDigit;
  }
  if (last === '3') {
    return numberSystem + middle.slice(0, 3) + '00000' + middle.slice(3, 5) + checkDigit;
  }
  if (last === '4') {
    return numberSystem + middle.slice(0, 4) + '00000' + middle.slice(4, 5) + checkDigit;
  }
  return numberSystem + middle.slice(0, 5) + '0000' + last + checkDigit;
}

/**
 * Classifies one scanner string: a plain product code, a GS1 element string, a GS1 Digital
 * Link, some other URL, or unknown. Never throws, and never opens a URL.
 */
export function readBarcode(raw: string, options?: ReadOptions): BarcodeReading {
  if (raw.length > MAX_SCAN_LENGTH) return unrecognised(raw, 'invalid');

  const scan = withoutSurroundingBlanks(raw);
  if (scan === '') return unrecognised(raw, 'invalid');

  // A non-GS1 identifier (]E0 on an EAN-13, ]Q1 on a plain QR ...) is dropped for classifying
  // only, and it rules out GS1 element data. `raw` keeps it.
  const identifier = AIM_IDENTIFIER.exec(scan)?.[0];
  const isNonGs1 = identifier !== undefined && !GS1_SYMBOLOGY_IDENTIFIER.test(scan);
  const text = isNonGs1 ? scan.slice(identifier.length) : scan;
  if (text === '') return unrecognised(raw, 'invalid');

  if (/^\d+$/.test(text)) {
    const reading = readPlainDigits(raw, text);
    if (reading) return reading;
  }

  if (!isNonGs1 && looksLikeElementString(text)) {
    return gs1Reading(raw, 'gs1_element_string', parseElementString(text, options));
  }

  if (isHttpUrl(text)) {
    // A Digital Link carries a GTIN in its path; any other URL is only recorded as text.
    // Either way the URL is read, never opened.
    const digitalLink = parseDigitalLink(text, options);
    if (digitalLink) return gs1Reading(raw, 'gs1_digital_link', digitalLink);
    return { ...unrecognised(raw, 'unparsed'), syntax: 'url' };
  }

  return unrecognised(raw, 'unparsed');
}

// Only for classifying, never for what is stored: `raw` keeps every character. Scanners end a scan
// with Enter (CR/LF), and a typed or pasted code often has a space on either side; neither must
// turn a good code into "unknown". Only spaces and tabs at the start, and spaces, tabs and CR/LF at
// the end, are ignored: anything inside the scan, or any other character, is left alone.
function withoutSurroundingBlanks(raw: string): string {
  const isBlank = (character: string | undefined) => character === ' ' || character === '\t';
  let start = 0;
  while (start < raw.length && isBlank(raw[start])) start++;
  let end = raw.length;
  while (end > start && (isBlank(raw[end - 1]) || raw[end - 1] === '\r' || raw[end - 1] === '\n'))
    end--;
  return raw.slice(start, end);
}

function isHttpUrl(text: string): boolean {
  // Whitespace is rejected up front because `new URL` would quietly trim it.
  if (!/^https?:\/\/\S+$/i.test(text)) return false;
  try {
    new URL(text);
    return true;
  } catch {
    return false;
  }
}

function unrecognised(raw: string, parseStatus: 'invalid' | 'unparsed'): BarcodeReading {
  return {
    raw,
    syntax: 'unknown',
    scope: 'unknown',
    gtin14: null,
    check_digit_valid: null,
    parse_status: parseStatus,
    elements: [],
    lot: null,
    serial: null,
    dates: [],
  };
}

// Store-specific numbers must not become fake global identifiers by being zero-padded, so a
// GTIN-14 is judged by the shorter code it pads:
// - six leading zeros: a padded EAN-8, judged by the EAN-8 rule;
// - one leading zero: a padded EAN-13 (or UPC-A), judged by the EAN-13 rule.
// A non-zero indicator digit means a real trade-item grouping, so that stays global.
function isPaddedRestrictedNumber(gtin14: string): boolean {
  if (gtin14.startsWith('000000')) return RESTRICTED_EAN8_PREFIX.test(gtin14.slice(6));
  return gtin14.startsWith('0') && RESTRICTED_EAN13_PREFIX.test(gtin14.slice(1));
}

function gs1Reading(raw: string, syntax: BarcodeSyntax, parse: Gs1Parse): BarcodeReading {
  const gtinElement = parse.elements.find((e) => e.ai === '01');
  const restricted = parse.gtin14 !== null && isPaddedRestrictedNumber(parse.gtin14);
  let scope: BarcodeScope = 'unknown';
  if (restricted) scope = 'restricted';
  else if (parse.gtin14 !== null) scope = 'global';
  return {
    raw,
    syntax,
    scope,
    gtin14: restricted ? null : parse.gtin14,
    check_digit_valid: gtinElement ? gtinElement.status === 'parsed' : null,
    parse_status: parse.parse_status,
    elements: parse.elements,
    lot: parse.lot,
    serial: parse.serial,
    dates: parse.dates,
  };
}

function readPlainDigits(raw: string, digits: string): BarcodeReading | null {
  switch (digits.length) {
    case 8:
      return readEightDigits(raw, digits);
    // For 12 and 13 digits we know the code's real length, so its own leading zeros are not
    // padding: judge it by the EAN-13 rule directly. (UPC-A is an EAN-13 with a leading 0.)
    case 12:
      return productCode(raw, 'upc_a', digits, RESTRICTED_EAN13_PREFIX.test('0' + digits));
    case 13:
      return productCode(raw, 'ean_13', digits, RESTRICTED_EAN13_PREFIX.test(digits));
    // A 14-digit code may be a padded shorter code of unknown length, so infer it from the zeros.
    case 14:
      return productCode(raw, 'gtin_14', digits, isPaddedRestrictedNumber(digits));
    default:
      return null;
  }
}

function readEightDigits(raw: string, digits: string): BarcodeReading {
  // UPC-E only exists for number systems 0 and 1, and must expand to a valid UPC-A.
  if (digits.startsWith('0') || digits.startsWith('1')) {
    const upcA = expandUpcE(digits);
    if (isValidCheckDigit(upcA)) return productCode(raw, 'upc_e', upcA, false);
  }
  return productCode(raw, 'ean_8', digits, RESTRICTED_EAN8_PREFIX.test(digits));
}

// `digits` is the full code (UPC-E: its expansion). The check digit decides everything:
// a wrong one means we cannot say what the code is, so it gets no scope and no GTIN.
function productCode(
  raw: string,
  syntax: BarcodeSyntax,
  digits: string,
  restricted: boolean,
): BarcodeReading {
  const base = unrecognised(raw, 'invalid');

  if (!isValidCheckDigit(digits)) {
    return { ...base, syntax, check_digit_valid: false };
  }
  if (restricted) {
    return {
      ...base,
      syntax,
      scope: 'restricted',
      check_digit_valid: true,
      parse_status: 'parsed',
    };
  }
  return {
    ...base,
    syntax,
    scope: 'global',
    gtin14: digits.padStart(14, '0'),
    check_digit_valid: true,
    parse_status: 'parsed',
  };
}
