import { afterEach, describe, expect, it, vi } from 'vitest';
import { expandUpcE, isValidCheckDigit, MAX_SCAN_LENGTH, readBarcode } from './barcode';

// Fields every reading has when nothing could be parsed.
const NO_GS1_DATA = { elements: [], lot: null, serial: null, dates: [] };

// Group separator: the character that ends a variable-length GS1 element.
const GS = '\x1d';

afterEach(() => {
  vi.useRealTimers();
});

describe('isValidCheckDigit', () => {
  it('accepts correct GS1 check digits for 8, 12, 13 and 14 digit codes', () => {
    expect(isValidCheckDigit('73513537')).toBe(true); // EAN-8
    expect(isValidCheckDigit('036000291452')).toBe(true); // UPC-A
    expect(isValidCheckDigit('4006381333931')).toBe(true); // EAN-13
    expect(isValidCheckDigit('00036000291452')).toBe(true); // GTIN-14
  });

  it('rejects a wrong check digit', () => {
    expect(isValidCheckDigit('036000291453')).toBe(false);
  });

  it('rejects input that is not all digits or too short, without throwing', () => {
    expect(isValidCheckDigit('')).toBe(false);
    expect(isValidCheckDigit('5')).toBe(false);
    expect(isValidCheckDigit('03600029145x')).toBe(false);
  });
});

describe('expandUpcE', () => {
  it('expands a UPC-E whose last manufacturer digit is 5-9', () => {
    expect(expandUpcE('01234565')).toBe('012345000065');
  });

  it('expands each of the other UPC-E patterns', () => {
    expect(expandUpcE('01234505')).toBe('012000003455'); // last digit 0
    expect(expandUpcE('01234515')).toBe('012100003455'); // 1
    expect(expandUpcE('01234525')).toBe('012200003455'); // 2
    expect(expandUpcE('01234535')).toBe('012300000455'); // 3
    expect(expandUpcE('01234545')).toBe('012340000055'); // 4
  });

  it('rejects input that is not 8 digits', () => {
    expect(() => expandUpcE('1234567')).toThrow(RangeError);
    expect(() => expandUpcE('1234567a')).toThrow(RangeError);
  });
});

describe('readBarcode: global product codes', () => {
  it('reads a UPC-A', () => {
    expect(readBarcode('036000291452')).toMatchObject({
      raw: '036000291452',
      syntax: 'upc_a',
      scope: 'global',
      gtin14: '00036000291452',
      check_digit_valid: true,
      parse_status: 'parsed',
      ...NO_GS1_DATA,
    });
  });

  it('reads an EAN-13', () => {
    expect(readBarcode('4006381333931')).toMatchObject({
      syntax: 'ean_13',
      scope: 'global',
      gtin14: '04006381333931',
    });
  });

  it('reads a UPC-E by expanding it', () => {
    expect(readBarcode('01234565')).toMatchObject({
      syntax: 'upc_e',
      scope: 'global',
      gtin14: '00012345000065',
      check_digit_valid: true,
      parse_status: 'parsed',
    });
  });

  it('reads an 8-digit code that is not a valid UPC-E as an EAN-8', () => {
    expect(readBarcode('73513537')).toMatchObject({
      syntax: 'ean_8',
      scope: 'global',
      gtin14: '00000073513537',
      check_digit_valid: true,
      parse_status: 'parsed',
    });
  });

  it('reads a GTIN-14', () => {
    expect(readBarcode('00036000291452')).toMatchObject({
      syntax: 'gtin_14',
      scope: 'global',
      gtin14: '00036000291452',
      check_digit_valid: true,
      parse_status: 'parsed',
    });
  });
});

describe('readBarcode: restricted scope', () => {
  it('flags a UPC-A starting with 2 as restricted, with no GTIN', () => {
    expect(readBarcode('212345678992')).toMatchObject({
      syntax: 'upc_a',
      scope: 'restricted',
      gtin14: null,
      check_digit_valid: true,
      parse_status: 'parsed',
    });
  });

  it('flags a UPC-A starting with 4 as restricted (it is EAN-13 prefix 04)', () => {
    expect(readBarcode('412345678903')).toMatchObject({
      syntax: 'upc_a',
      scope: 'restricted',
      gtin14: null,
      check_digit_valid: true,
      parse_status: 'parsed',
    });
  });

  it('flags EAN-13 prefixes 02, 04 and 2 as restricted', () => {
    expect(readBarcode('0212345678992')).toMatchObject({ scope: 'restricted', gtin14: null });
    expect(readBarcode('0412345678996')).toMatchObject({ scope: 'restricted', gtin14: null });
    expect(readBarcode('2012345678903')).toMatchObject({ scope: 'restricted', gtin14: null });
  });

  it('flags an EAN-8 starting with 0 or 2 as restricted', () => {
    expect(readBarcode('00000017')).toMatchObject({
      syntax: 'ean_8',
      scope: 'restricted',
      gtin14: null,
      check_digit_valid: true,
      parse_status: 'parsed',
    });
    expect(readBarcode('20123451')).toMatchObject({
      syntax: 'ean_8',
      scope: 'restricted',
      gtin14: null,
    });
  });

  // The same store-only numbers, zero-padded to 14 digits (F1): padding must not turn them
  // into global identifiers, whatever length they arrive in.
  it.each([
    ['00212345678992', 'UPC-A 212345678992'],
    ['00000020123451', 'EAN-8 20123451'],
    ['00000000000017', 'EAN-8 00000017'],
  ])('flags the 14-digit form %s (%s) as restricted, with no GTIN', (code) => {
    expect(readBarcode(code)).toMatchObject({
      syntax: 'gtin_14',
      scope: 'restricted',
      gtin14: null,
      check_digit_valid: true,
      parse_status: 'parsed',
    });
  });

  it('flags a padded restricted EAN-8 inside GS1 AI 01 as restricted', () => {
    expect(readBarcode('0100000020123451')).toMatchObject({
      syntax: 'gs1_element_string',
      scope: 'restricted',
      gtin14: null,
    });
  });

  it('keeps a 14-digit code global when its indicator digit is not 0', () => {
    expect(readBarcode('10212345678999')).toMatchObject({
      syntax: 'gtin_14',
      scope: 'global',
      gtin14: '10212345678999',
    });
  });

  // F4: a 12- or 13-digit code's own leading zeros are not padding, so it is judged only by the
  // EAN-13 rule, never mistaken for a padded EAN-8.
  it('keeps a UPC-A with four leading zeros global', () => {
    expect(readBarcode('000021234590')).toMatchObject({
      syntax: 'upc_a',
      scope: 'global',
      gtin14: '00000021234590',
    });
  });

  it('keeps an EAN-13 with five leading zeros global', () => {
    expect(readBarcode('0000021234590')).toMatchObject({
      syntax: 'ean_13',
      scope: 'global',
      gtin14: '00000021234590',
    });
  });

  it('keeps an ordinary padded product code global', () => {
    expect(readBarcode('00036000291452')).toMatchObject({
      scope: 'global',
      gtin14: '00036000291452',
    });
  });
});

describe('readBarcode: UPC-E versus EAN-8', () => {
  it('prefers UPC-E when an 8-digit code starting with 0 expands to a valid UPC-A', () => {
    expect(readBarcode('02345673')).toMatchObject({ syntax: 'upc_e', scope: 'global' });
  });
});

describe('readBarcode: check digit failures', () => {
  it('marks a UPC-A with a wrong check digit as invalid', () => {
    expect(readBarcode('036000291453')).toMatchObject({
      syntax: 'upc_a',
      scope: 'unknown',
      check_digit_valid: false,
      gtin14: null,
      parse_status: 'invalid',
    });
  });

  it('marks wrong EAN-8, EAN-13 and GTIN-14 check digits as invalid', () => {
    for (const [code, syntax] of [
      ['73513538', 'ean_8'],
      ['4006381333932', 'ean_13'],
      ['00036000291453', 'gtin_14'],
    ] as const) {
      expect(readBarcode(code)).toMatchObject({
        syntax,
        scope: 'unknown',
        check_digit_valid: false,
        gtin14: null,
        parse_status: 'invalid',
      });
    }
  });

  it('does not give a restricted-looking code a scope when its check digit is wrong', () => {
    expect(readBarcode('212345678991')).toMatchObject({
      scope: 'unknown',
      check_digit_valid: false,
      parse_status: 'invalid',
    });
  });
});

describe('readBarcode: scanner terminator and raw text', () => {
  it('keeps raw exactly as received but ignores a trailing CR/LF', () => {
    const reading = readBarcode('036000291452\r\n');

    expect(reading.raw).toBe('036000291452\r\n');
    expect(reading.gtin14).toBe('00036000291452');
  });

  it('ignores leading and trailing spaces and tabs when classifying, and keeps raw as received', () => {
    const reading = readBarcode(' 036000291452 ');

    expect(reading).toMatchObject({
      raw: ' 036000291452 ',
      syntax: 'upc_a',
      scope: 'global',
      gtin14: '00036000291452',
      check_digit_valid: true,
      parse_status: 'parsed',
    });
    const messy = '\t036000291452\t \r\n';
    expect(readBarcode(messy)).toMatchObject({ raw: messy, syntax: 'upc_a' });
  });

  it('reads a GTIN-14 typed with surrounding spaces', () => {
    expect(readBarcode('  00036000291452 ')).toMatchObject({
      raw: '  00036000291452 ',
      syntax: 'gtin_14',
      gtin14: '00036000291452',
    });
  });

  it('still parses a GS1 element string that has a trailing space', () => {
    const clean = '0100036000291452' + '17270630';
    const spaced = readBarcode(clean + ' ');

    expect(spaced).toEqual({ ...readBarcode(clean), raw: clean + ' ' });
    expect(spaced).toMatchObject({ syntax: 'gs1_element_string', parse_status: 'parsed' });
  });

  it('does not ignore spaces inside the scan, or other whitespace around it', () => {
    expect(readBarcode('03600 0291452')).toMatchObject({ syntax: 'unknown', gtin14: null });
    expect(readBarcode('\n036000291452')).toMatchObject({ syntax: 'unknown', gtin14: null });
    expect(readBarcode('\u00a0036000291452')).toMatchObject({ syntax: 'unknown', gtin14: null });
  });

  it('marks a scan of only spaces as invalid, like an empty one', () => {
    expect(readBarcode('   ')).toMatchObject({
      raw: '   ',
      syntax: 'unknown',
      parse_status: 'invalid',
    });
  });
});

describe('readBarcode: everything else', () => {
  it('treats free text as unknown and unparsed', () => {
    expect(readBarcode('hello world')).toEqual({
      raw: 'hello world',
      syntax: 'unknown',
      scope: 'unknown',
      gtin14: null,
      check_digit_valid: null,
      parse_status: 'unparsed',
      ...NO_GS1_DATA,
    });
  });

  it('treats digit strings of other lengths as unknown and unparsed', () => {
    expect(readBarcode('1234567890')).toMatchObject({
      syntax: 'unknown',
      parse_status: 'unparsed',
    });
  });

  it('treats an http(s) URL as a url, never as a product', () => {
    expect(readBarcode('https://example.com/promo')).toEqual({
      raw: 'https://example.com/promo',
      syntax: 'url',
      scope: 'unknown',
      gtin14: null,
      check_digit_valid: null,
      parse_status: 'unparsed',
      ...NO_GS1_DATA,
    });
    expect(readBarcode('http://example.com')).toMatchObject({ syntax: 'url' });
  });

  it('does not treat other schemes or malformed URLs as urls', () => {
    expect(readBarcode('ftp://example.com')).toMatchObject({ syntax: 'unknown' });
    expect(readBarcode('javascript:alert(1)')).toMatchObject({ syntax: 'unknown' });
    expect(readBarcode('https://')).toMatchObject({ syntax: 'unknown' });
    expect(readBarcode('https://example.com/a b')).toMatchObject({ syntax: 'unknown' });
  });

  it('reads a URL with spaces around it as a url, with raw unchanged', () => {
    expect(readBarcode(' https://example.com ')).toMatchObject({
      raw: ' https://example.com ',
      syntax: 'url',
    });
  });

  it('marks an empty scan as unknown and invalid', () => {
    expect(readBarcode('')).toMatchObject({
      raw: '',
      syntax: 'unknown',
      scope: 'unknown',
      gtin14: null,
      check_digit_valid: null,
      parse_status: 'invalid',
    });
    expect(readBarcode('\r\n')).toMatchObject({ syntax: 'unknown', parse_status: 'invalid' });
  });

  it('marks a scan over MAX_SCAN_LENGTH as invalid, and keeps raw untruncated', () => {
    const tooLong = '1'.repeat(MAX_SCAN_LENGTH + 1);
    const reading = readBarcode(tooLong);

    expect(reading).toMatchObject({ syntax: 'unknown', gtin14: null, parse_status: 'invalid' });
    expect(reading.raw).toBe(tooLong);
  });

  it('accepts a scan of exactly MAX_SCAN_LENGTH characters', () => {
    expect(readBarcode('1'.repeat(MAX_SCAN_LENGTH))).toMatchObject({
      syntax: 'unknown',
      parse_status: 'unparsed',
    });
  });
});

describe('readBarcode: GS1 element strings', () => {
  it('reads a message with no separator and calls the lot ambiguous', () => {
    const raw = '010003600029145217270630' + '10ABC123';
    const reading = readBarcode(raw, { referenceYear: 2026 });

    expect(reading).toMatchObject({
      raw,
      syntax: 'gs1_element_string',
      scope: 'global',
      gtin14: '00036000291452',
      check_digit_valid: true,
      parse_status: 'ambiguous',
    });
    expect(reading.dates).toEqual([
      {
        date_kind: 'use_by_or_expiry',
        raw_encoded_value: '270630',
        normalized_date: '2027-06-30',
        precision: 'day',
      },
    ]);
    expect(reading.lot).toEqual({ value: 'ABC123', status: 'ambiguous' });
    expect(reading.elements.map((e) => e.ai)).toEqual(['01', '17', '10']);
  });

  it('reads a message with a symbology identifier and a GS as parsed', () => {
    const reading = readBarcode(']d2010003600029145210ABC123' + GS + '15280300', {
      referenceYear: 2026,
    });

    expect(reading.syntax).toBe('gs1_element_string');
    expect(reading.parse_status).toBe('parsed');
    expect(reading.lot).toEqual({ value: 'ABC123', status: 'parsed' });
    expect(reading.dates[0]).toMatchObject({
      date_kind: 'best_before',
      normalized_date: '2028-03',
      precision: 'month',
    });
  });

  it('trusts the end of the message when separatorTrusted is set', () => {
    const reading = readBarcode('0100036000291452' + '10ABC123', { separatorTrusted: true });

    expect(reading.parse_status).toBe('parsed');
    expect(reading.lot).toEqual({ value: 'ABC123', status: 'parsed' });
  });

  it('reads a serial number', () => {
    const reading = readBarcode(`]C1010003600029145221SER99${GS}`);

    expect(reading.serial).toEqual({ value: 'SER99', status: 'parsed' });
    expect(reading.lot).toBeNull();
    expect(reading.parse_status).toBe('parsed');
  });

  it('keeps an element with no dedicated field, such as a weight, in elements', () => {
    const reading = readBarcode(`]C1010003600029145231030012501727063010LOT1${GS}`, {
      referenceYear: 2026,
    });

    expect(reading.elements).toEqual([
      { ai: '01', raw_value: '00036000291452', status: 'parsed' },
      { ai: '3103', raw_value: '001250', status: 'parsed' },
      { ai: '17', raw_value: '270630', status: 'parsed' },
      { ai: '10', raw_value: 'LOT1', status: 'parsed' },
    ]);
    expect(reading.parse_status).toBe('parsed');
  });

  it('marks an over-length lot ambiguous and keeps all of it', () => {
    const lot = 'L'.repeat(21);
    const reading = readBarcode(`]C1010003600029145210${lot}${GS}`);

    expect(reading.lot).toEqual({ value: lot, status: 'ambiguous' });
    expect(reading.parse_status).toBe('ambiguous');
    expect(reading.gtin14).toBe('00036000291452');
  });

  it('reads a message with no AI 01 without a GTIN or scope', () => {
    const reading = readBarcode(`]C110LOT7${GS}17270630`, { referenceYear: 2026 });

    expect(reading).toMatchObject({
      syntax: 'gs1_element_string',
      scope: 'unknown',
      gtin14: null,
      check_digit_valid: null,
      parse_status: 'parsed',
    });
    expect(reading.lot?.value).toBe('LOT7');
  });

  it('rejects a GTIN with a wrong check digit', () => {
    expect(readBarcode('0100036000291453')).toMatchObject({
      syntax: 'gs1_element_string',
      scope: 'unknown',
      gtin14: null,
      check_digit_valid: false,
      parse_status: 'invalid',
    });
  });

  it('calls a reading ambiguous when it stops at an unknown AI', () => {
    expect(readBarcode('0100036000291452' + '99XYZ')).toMatchObject({
      syntax: 'gs1_element_string',
      gtin14: '00036000291452',
      parse_status: 'ambiguous',
    });
  });

  it('marks an impossible date invalid without making the reading invalid', () => {
    const reading = readBarcode(`]C1010003600029145217270230${GS}`);

    expect(reading.dates).toEqual([]);
    expect(reading.elements[1]).toMatchObject({ ai: '17', status: 'invalid' });
    expect(reading.gtin14).toBe('00036000291452');
    expect(reading.parse_status).toBe('ambiguous');
  });

  it('keeps a restricted-circulation number out of the global GTIN, but still reads the rest', () => {
    const reading = readBarcode('0102123456789928' + '17270630', { referenceYear: 2026 });

    expect(reading).toMatchObject({
      syntax: 'gs1_element_string',
      scope: 'restricted',
      gtin14: null,
      check_digit_valid: true,
      parse_status: 'parsed',
    });
    expect(reading.dates[0]?.normalized_date).toBe('2027-06-30');
    expect(reading.elements[0]).toEqual({
      ai: '01',
      raw_value: '02123456789928',
      status: 'parsed',
    });
  });

  it('keeps a GTIN-14 with a non-zero indicator digit global', () => {
    // Same digits after the indicator, but indicator 1 means a trade-item grouping, not an RCN.
    expect(readBarcode('01' + '12123456789925')).toMatchObject({
      scope: 'global',
      gtin14: '12123456789925',
    });
  });

  it('reads a bare AI 01 element as a GS1 message, not a product code', () => {
    expect(readBarcode('0100036000291452')).toMatchObject({
      syntax: 'gs1_element_string',
      gtin14: '00036000291452',
      parse_status: 'parsed',
    });
  });

  it('ignores a trailing CR/LF but keeps raw', () => {
    const reading = readBarcode(`]d2010003600029145210ABC${GS}\r\n`);

    expect(reading.raw.endsWith('\r\n')).toBe(true);
    expect(reading.lot).toEqual({ value: 'ABC', status: 'parsed' });
  });

  it('treats any text containing GS as an element string', () => {
    expect(readBarcode(`hello${GS}world`)).toMatchObject({
      syntax: 'gs1_element_string',
      gtin14: null,
      parse_status: 'ambiguous',
    });
  });

  it('leaves plain 12 and 14 digit codes alone', () => {
    expect(readBarcode('00036000291452').syntax).toBe('gtin_14');
    expect(readBarcode('036000291452').syntax).toBe('upc_a');
  });

  it('uses the current UTC year when no reference year is given', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2076-03-01T00:00:00Z'));

    expect(readBarcode(`]C1010003600029145217000101${GS}`).dates[0]?.normalized_date).toBe(
      '2100-01-01',
    );
  });
});

describe('readBarcode: AIM symbology identifiers', () => {
  it('reads a product code that arrives with a non-GS1 identifier', () => {
    const raw = ']E04006381333931';

    expect(readBarcode(raw)).toMatchObject({
      raw,
      syntax: 'ean_13',
      scope: 'global',
      gtin14: '04006381333931',
      check_digit_valid: true,
      parse_status: 'parsed',
    });
    expect(readBarcode(']E473513537')).toMatchObject({ syntax: 'ean_8', gtin14: '00000073513537' });
    expect(readBarcode(']A0036000291452\r\n')).toMatchObject({ syntax: 'upc_a' });
  });

  it('reads a URL that arrives with a non-GS1 identifier as a url', () => {
    const raw = ']Q1https://example.com/promo';

    expect(readBarcode(raw)).toMatchObject({ raw, syntax: 'url', parse_status: 'unparsed' });
  });

  it('still finds a Digital Link behind a non-GS1 identifier', () => {
    expect(
      readBarcode(']Q1https://example.com/01/00036000291452?17=270630', { referenceYear: 2026 }),
    ).toMatchObject({ syntax: 'gs1_digital_link', gtin14: '00036000291452' });
  });

  it('never reads data behind a non-GS1 identifier as a GS1 element string', () => {
    const lookalike = '01000360002914521727063010ABC';

    expect(readBarcode(']d1' + lookalike)).toMatchObject({
      syntax: 'unknown',
      gtin14: null,
      parse_status: 'unparsed',
      ...NO_GS1_DATA,
    });
    expect(readBarcode(`]d110ABC${GS}17270630`).syntax).toBe('unknown');
  });

  it('marks an identifier with nothing after it invalid', () => {
    expect(readBarcode(']E0')).toMatchObject({ syntax: 'unknown', parse_status: 'invalid' });
  });

  it.each([']C1', ']e0', ']d2', ']Q3', ']J1'])('reads data behind the GS1 identifier %s', (id) => {
    const reading = readBarcode(`${id}010003600029145210ABC${GS}`);

    expect(reading).toMatchObject({
      syntax: 'gs1_element_string',
      gtin14: '00036000291452',
      parse_status: 'parsed',
    });
    expect(reading.raw.startsWith(id)).toBe(true);
  });
});

describe('readBarcode: GS1 Digital Link', () => {
  it('reads a Digital Link with a lot and an expiry date', () => {
    const reading = readBarcode('https://example.com/01/00036000291452/10/ABC123?17=270630', {
      referenceYear: 2026,
    });

    expect(reading).toMatchObject({
      syntax: 'gs1_digital_link',
      scope: 'global',
      gtin14: '00036000291452',
      check_digit_valid: true,
      parse_status: 'parsed',
    });
    expect(reading.lot).toEqual({ value: 'ABC123', status: 'parsed' });
    expect(reading.dates[0]?.normalized_date).toBe('2027-06-30');
  });

  it('reads a serial from the path', () => {
    const reading = readBarcode('https://example.com/01/00036000291452/21/SN42');

    expect(reading.syntax).toBe('gs1_digital_link');
    expect(reading.serial).toEqual({ value: 'SN42', status: 'parsed' });
  });

  it('reads a Digital Link with no query string', () => {
    expect(readBarcode('http://example.com/01/00036000291452')).toMatchObject({
      syntax: 'gs1_digital_link',
      gtin14: '00036000291452',
      parse_status: 'parsed',
      dates: [],
      lot: null,
    });
  });

  it('rejects a Digital Link whose GTIN has a wrong check digit', () => {
    expect(readBarcode('https://example.com/01/00036000291453')).toMatchObject({
      syntax: 'gs1_digital_link',
      scope: 'unknown',
      gtin14: null,
      check_digit_valid: false,
      parse_status: 'invalid',
    });
  });

  it('keeps a restricted-circulation number out of the global GTIN', () => {
    const reading = readBarcode('https://example.com/01/02123456789928?17=270630', {
      referenceYear: 2026,
    });

    expect(reading).toMatchObject({
      syntax: 'gs1_digital_link',
      scope: 'restricted',
      gtin14: null,
      check_digit_valid: true,
      parse_status: 'parsed',
    });
    expect(reading.dates[0]?.normalized_date).toBe('2027-06-30');
  });

  it('keeps a plain marketing URL as a url', () => {
    expect(readBarcode('https://example.com/promo?utm_source=pack&17=270630')).toMatchObject({
      syntax: 'url',
      gtin14: null,
      parse_status: 'unparsed',
      ...NO_GS1_DATA,
    });
  });

  it('keeps a URL without a /01/<digits> segment as a url', () => {
    expect(readBarcode('https://example.com/01/about')).toMatchObject({ syntax: 'url' });
    expect(readBarcode('https://example.com/?01=00036000291452')).toMatchObject({ syntax: 'url' });
  });
});

describe('readBarcode: never throws', () => {
  it('survives awkward input', () => {
    const inputs = [
      GS,
      `${GS}${GS}${GS}`,
      ']',
      ']C1',
      ']C1' + GS,
      '01',
      '01' + '9'.repeat(14),
      '01' + '9'.repeat(100),
      `0100036000291452${GS}`,
      `0100036000291452${GS}${GS}10`,
      '3103',
      'https://example.com/01/',
      'https://example.com/01/00036000291452/10/%',
      'https://example.com/01/00036000291452/10/%E0%A4%A',
      'https://example.com/01/00036000291452?17=%',
      'https://example.com/01/00036000291452/10/' + 'A'.repeat(MAX_SCAN_LENGTH),
      'https://[::1/01/00036000291452',
      'http://%/01/00036000291452',
      '\u0000\ud800',
    ];
    for (const input of inputs) {
      expect(() => readBarcode(input)).not.toThrow();
    }
  });

  it('survives pseudo-random strings from a GS1-flavoured alphabet', () => {
    const pieces = ['0', '1', '7', '9', '3', '10', '17', '01', GS, ']C1', 'A', '/', '%', '?', '='];
    // A tiny seeded generator keeps the test repeatable.
    let seed = 12345;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let i = 0; i < 2000; i++) {
      let text = next(2) === 0 ? 'https://x.example/01/' : '';
      for (let j = next(40); j > 0; j--) text += pieces[next(pieces.length)];
      expect(() => readBarcode(text, { referenceYear: 2026 })).not.toThrow();
    }
  });
});
