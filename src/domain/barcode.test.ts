import { describe, expect, it } from 'vitest';
import { expandUpcE, isValidCheckDigit, MAX_SCAN_LENGTH, readBarcode } from './barcode';

// Fields every reading has when nothing could be parsed.
const NO_GS1_DATA = { elements: [], lot: null, serial: null, dates: [] };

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

  it('trims nothing except trailing CR/LF', () => {
    expect(readBarcode(' 036000291452')).toMatchObject({ syntax: 'unknown', gtin14: null });
    expect(readBarcode('036000291452 ')).toMatchObject({ syntax: 'unknown', gtin14: null });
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
    expect(readBarcode(' https://example.com')).toMatchObject({ syntax: 'unknown' });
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
