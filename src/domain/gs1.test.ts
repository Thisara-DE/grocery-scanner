import { describe, expect, it } from 'vitest';
import { gs1DateToNormalized, parseDigitalLink, parseElementString } from './gs1';

const GS = '\x1d';
const GTIN = '00036000291452'; // valid check digit
const BAD_GTIN = '00036000291453';
const OPTIONS = { referenceYear: 2026 };

// A parsed list of element AIs and statuses is easier to read than the full objects.
function summary(elements: { ai: string; status: string }[]) {
  return elements.map((e) => `${e.ai}:${e.status}`);
}

describe('gs1DateToNormalized', () => {
  it('reads a full date', () => {
    expect(gs1DateToNormalized('270630', 2026)).toBe('2027-06-30');
    expect(gs1DateToNormalized('260101', 2026)).toBe('2026-01-01');
  });

  it('uses month precision when the day is 00', () => {
    expect(gs1DateToNormalized('280300', 2026)).toBe('2028-03');
    expect(gs1DateToNormalized('280200', 2026)).toBe('2028-02');
  });

  it('chooses the century by distance from the reference year', () => {
    expect(gs1DateToNormalized('770101', 2026)).toBe('1977-01-01'); // 51 ahead: last century
    expect(gs1DateToNormalized('760101', 2026)).toBe('2076-01-01'); // 50 ahead: this century
    expect(gs1DateToNormalized('000101', 2026)).toBe('2000-01-01');
    expect(gs1DateToNormalized('000101', 2076)).toBe('2100-01-01'); // 76 behind: next century
    expect(gs1DateToNormalized('260101', 2076)).toBe('2126-01-01'); // exactly 50 behind
    expect(gs1DateToNormalized('270101', 2076)).toBe('2027-01-01'); // 49 behind: this century
  });

  it('knows leap years', () => {
    expect(gs1DateToNormalized('280229', 2026)).toBe('2028-02-29');
    expect(gs1DateToNormalized('000229', 2026)).toBe('2000-02-29');
    expect(gs1DateToNormalized('270229', 2026)).toBeNull();
  });

  it('rejects impossible dates and malformed input', () => {
    expect(gs1DateToNormalized('270230', 2026)).toBeNull();
    expect(gs1DateToNormalized('000000', 2026)).toBeNull();
    expect(gs1DateToNormalized('271301', 2026)).toBeNull();
    expect(gs1DateToNormalized('270001', 2026)).toBeNull();
    expect(gs1DateToNormalized('270632', 2026)).toBeNull();
    expect(gs1DateToNormalized('270431', 2026)).toBeNull();
    expect(gs1DateToNormalized('27063', 2026)).toBeNull();
    expect(gs1DateToNormalized('2706300', 2026)).toBeNull();
    expect(gs1DateToNormalized('27ab30', 2026)).toBeNull();
    expect(gs1DateToNormalized('', 2026)).toBeNull();
  });
});

describe('parseElementString: separators', () => {
  it('flags a variable-length element that runs to the end of a message with no GS', () => {
    const parse = parseElementString(`01${GTIN}17270630` + '10ABC123', OPTIONS);

    expect(parse.gtin14).toBe(GTIN);
    expect(parse.parse_status).toBe('ambiguous');
    expect(summary(parse.elements)).toEqual(['01:parsed', '17:parsed', '10:ambiguous']);
    expect(parse.lot).toEqual({ value: 'ABC123', status: 'ambiguous' });
    expect(parse.dates).toEqual([
      {
        date_kind: 'use_by_or_expiry',
        raw_encoded_value: '270630',
        normalized_date: '2027-06-30',
        precision: 'day',
      },
    ]);
  });

  it('trusts the end of the message when the scanner is known to keep GS', () => {
    const parse = parseElementString(`01${GTIN}17270630` + '10ABC123', {
      ...OPTIONS,
      separatorTrusted: true,
    });

    expect(parse.parse_status).toBe('parsed');
    expect(parse.lot).toEqual({ value: 'ABC123', status: 'parsed' });
  });

  it('does not trust the end of the message by default', () => {
    expect(parseElementString(`01${GTIN}10ABC123`, OPTIONS).lot?.status).toBe('ambiguous');
    expect(
      parseElementString(`01${GTIN}10ABC123`, { ...OPTIONS, separatorTrusted: false }).lot?.status,
    ).toBe('ambiguous');
  });

  it('reads a message that ends a variable-length element with GS as parsed', () => {
    const parse = parseElementString(`]d201${GTIN}10ABC123${GS}15280300`, OPTIONS);

    expect(parse.parse_status).toBe('parsed');
    expect(parse.lot).toEqual({ value: 'ABC123', status: 'parsed' });
    expect(parse.dates[0]).toMatchObject({
      date_kind: 'best_before',
      raw_encoded_value: '280300',
      normalized_date: '2028-03',
      precision: 'month',
    });
  });

  it('treats a final variable-length element as parsed once the message contains a GS', () => {
    const parse = parseElementString(`01${GTIN}10ABC${GS}21XYZ9`, OPTIONS);

    expect(parse.parse_status).toBe('parsed');
    expect(parse.serial).toEqual({ value: 'XYZ9', status: 'parsed' });
  });

  it('keeps fixed-length elements parsed when only the lot is ambiguous', () => {
    const parse = parseElementString(`01${GTIN}11270101` + '10LOT', OPTIONS);

    expect(summary(parse.elements)).toEqual(['01:parsed', '11:parsed', '10:ambiguous']);
  });
});

describe('parseElementString: symbology identifiers', () => {
  it.each([']C1', ']e0', ']d2', ']Q3', ']J1'])('skips a leading %s', (prefix) => {
    const parse = parseElementString(`${prefix}01${GTIN}10LOT${GS}`, OPTIONS);

    expect(parse.gtin14).toBe(GTIN);
    expect(parse.lot?.value).toBe('LOT');
    expect(parse.parse_status).toBe('parsed');
  });

  it('does not skip an identifier that is not a GS1 one', () => {
    const parse = parseElementString(`]E001${GTIN}`, OPTIONS);

    expect(parse.gtin14).toBeNull();
    expect(parse.parse_status).toBe('ambiguous');
  });

  it('only skips an identifier at the very start', () => {
    const parse = parseElementString(`01${GTIN}10A]C1B${GS}`, OPTIONS);

    expect(parse.lot?.value).toBe('A]C1B');
  });
});

describe('parseElementString: dates', () => {
  it('maps each date AI to its kind', () => {
    const parse = parseElementString(
      `01${GTIN}11260101` + `13260202` + `15260303` + `16260404` + `17260505`,
      OPTIONS,
    );

    expect(parse.dates.map((d) => [d.date_kind, d.normalized_date])).toEqual([
      ['manufactured', '2026-01-01'],
      ['packed', '2026-02-02'],
      ['best_before', '2026-03-03'],
      ['sell_by', '2026-04-04'],
      ['use_by_or_expiry', '2026-05-05'],
    ]);
    expect(parse.parse_status).toBe('parsed');
  });

  it('marks an impossible date invalid, with no date, and the whole reading ambiguous', () => {
    const parse = parseElementString(`]C101${GTIN}17270230` + `10ABC${GS}`, OPTIONS);

    expect(summary(parse.elements)).toEqual(['01:parsed', '17:invalid', '10:parsed']);
    expect(parse.elements[1]?.raw_value).toBe('270230');
    expect(parse.dates).toEqual([]);
    expect(parse.gtin14).toBe(GTIN);
    expect(parse.parse_status).toBe('ambiguous');
  });

  it('marks 000000 invalid', () => {
    const parse = parseElementString(`]C101${GTIN}15000000`, OPTIONS);

    expect(parse.elements[1]).toEqual({ ai: '15', raw_value: '000000', status: 'invalid' });
    expect(parse.dates).toEqual([]);
  });

  it('does not make a date out of AI 12 (due date)', () => {
    const parse = parseElementString(`]C101${GTIN}12270630`, OPTIONS);

    expect(summary(parse.elements)).toEqual(['01:parsed', '12:parsed']);
    expect(parse.dates).toEqual([]);
  });
});

describe('parseElementString: GTIN and other elements', () => {
  it('rejects a GTIN with a wrong check digit and reports the whole reading invalid', () => {
    const parse = parseElementString(`01${BAD_GTIN}10LOT${GS}`, OPTIONS);

    expect(parse.gtin14).toBeNull();
    expect(parse.parse_status).toBe('invalid');
    expect(parse.elements[0]).toEqual({ ai: '01', raw_value: BAD_GTIN, status: 'invalid' });
    expect(parse.lot?.value).toBe('LOT');
  });

  it('reads a serial number from AI 21', () => {
    const parse = parseElementString(`01${GTIN}21SER99${GS}`, OPTIONS);

    expect(parse.serial).toEqual({ value: 'SER99', status: 'parsed' });
    expect(parse.lot).toBeNull();
  });

  it('keeps elements without a dedicated field, in order', () => {
    const parse = parseElementString(`]C101${GTIN}3103001250` + `17270630` + `10LOT1`, {
      ...OPTIONS,
      separatorTrusted: true,
    });

    expect(parse.elements).toEqual([
      { ai: '01', raw_value: GTIN, status: 'parsed' },
      { ai: '3103', raw_value: '001250', status: 'parsed' },
      { ai: '17', raw_value: '270630', status: 'parsed' },
      { ai: '10', raw_value: 'LOT1', status: 'parsed' },
    ]);
    expect(parse.parse_status).toBe('parsed');
  });

  it('reads a message with no AI 01', () => {
    const parse = parseElementString(`]C110LOT7${GS}17270630`, OPTIONS);

    expect(parse.gtin14).toBeNull();
    expect(parse.parse_status).toBe('parsed');
    expect(parse.lot?.value).toBe('LOT7');
    expect(parse.dates).toHaveLength(1);
  });

  it('reads the three- and four-digit AIs of the supported ranges', () => {
    const parse = parseElementString(
      `]C1410${'1234567890128'}` + `3922123${GS}` + `3931978456${GS}` + `422840${GS}`,
      OPTIONS,
    );

    expect(summary(parse.elements)).toEqual([
      '410:parsed',
      '3922:parsed',
      '3931:parsed',
      '422:parsed',
    ]);
    expect(parse.elements[1]?.raw_value).toBe('123');
    expect(parse.elements[2]?.raw_value).toBe('978456');
  });
});

describe('parseElementString: maximum lengths', () => {
  it('accepts a 20-character lot and serial', () => {
    const value = 'A'.repeat(20);
    const parse = parseElementString(`01${GTIN}10${value}${GS}21${value}${GS}`, OPTIONS);

    expect(parse.lot).toEqual({ value, status: 'parsed' });
    expect(parse.serial).toEqual({ value, status: 'parsed' });
    expect(parse.parse_status).toBe('parsed');
  });

  it('marks a lot over 20 characters ambiguous and never truncates it', () => {
    const value = 'A'.repeat(21);
    const parse = parseElementString(`01${GTIN}10${value}${GS}`, {
      ...OPTIONS,
      separatorTrusted: true,
    });

    expect(parse.lot).toEqual({ value, status: 'ambiguous' });
    expect(parse.elements[1]).toEqual({ ai: '10', raw_value: value, status: 'ambiguous' });
    expect(parse.parse_status).toBe('ambiguous');
  });

  it('marks a serial over 20 characters ambiguous', () => {
    const parse = parseElementString(`01${GTIN}21${'9'.repeat(21)}${GS}`, OPTIONS);

    expect(parse.serial?.status).toBe('ambiguous');
  });

  it('marks AI 30 and 37 values over 8 digits ambiguous', () => {
    const ok = parseElementString(`]C130${'1'.repeat(8)}${GS}37${'2'.repeat(8)}${GS}`, OPTIONS);
    const tooLong = parseElementString(
      `]C130${'1'.repeat(9)}${GS}37${'2'.repeat(9)}${GS}`,
      OPTIONS,
    );

    expect(summary(ok.elements)).toEqual(['30:parsed', '37:parsed']);
    expect(summary(tooLong.elements)).toEqual(['30:ambiguous', '37:ambiguous']);
    expect(tooLong.elements[0]?.raw_value).toBe('1'.repeat(9));
  });

  it('marks non-digit content in a numeric AI invalid', () => {
    const parse = parseElementString(`]C137ABC${GS}`, OPTIONS);

    expect(summary(parse.elements)).toEqual(['37:invalid']);
  });
});

describe('parseElementString: malformed input', () => {
  it('stops at an unknown AI and calls the reading ambiguous', () => {
    const parse = parseElementString(`01${GTIN}99XYZ`, OPTIONS);

    expect(parse.parse_status).toBe('ambiguous');
    expect(parse.gtin14).toBe(GTIN);
    expect(summary(parse.elements)).toEqual(['01:parsed']);
  });

  it('does not read anything after an unknown AI', () => {
    const parse = parseElementString(`01${GTIN}99XYZ${GS}10LOT${GS}`, OPTIONS);

    expect(parse.lot).toBeNull();
    expect(parse.parse_status).toBe('ambiguous');
  });

  it('marks a truncated fixed-length element invalid', () => {
    const parse = parseElementString(`]C101${GTIN}1727`, OPTIONS);

    expect(parse.elements[1]).toEqual({ ai: '17', raw_value: '27', status: 'invalid' });
    expect(parse.dates).toEqual([]);
    expect(parse.parse_status).toBe('ambiguous');
  });

  it('marks an empty variable-length value invalid and carries on after the GS', () => {
    const parse = parseElementString(`01${GTIN}10${GS}21S1${GS}`, OPTIONS);

    expect(summary(parse.elements)).toEqual(['01:parsed', '10:invalid', '21:parsed']);
    expect(parse.lot).toBeNull();
    expect(parse.serial?.value).toBe('S1');
    expect(parse.parse_status).toBe('ambiguous');
  });

  it('finds nothing in a message that is only a symbology identifier', () => {
    expect(parseElementString(']C1')).toMatchObject({
      gtin14: null,
      parse_status: 'unparsed',
      elements: [],
    });
  });

  it('never throws on odd input', () => {
    for (const text of [
      '',
      GS,
      `${GS}${GS}`,
      ']',
      ']C',
      '0',
      '01',
      '3',
      '31',
      '310',
      '3103',
      '10',
    ]) {
      expect(() => parseElementString(text)).not.toThrow();
    }
  });
});

describe('parseElementString: options', () => {
  it('falls back to the current year when referenceYear is not a usable year', () => {
    for (const referenceYear of [Number.NaN, 1.5, Infinity, -5]) {
      expect(() => parseElementString(`01${GTIN}17270630`, { referenceYear })).not.toThrow();
    }
  });
});

describe('parseDigitalLink', () => {
  it('reads the GTIN, lot and an expiry date from the query', () => {
    const parse = parseDigitalLink(`https://example.com/01/${GTIN}/10/ABC123?17=270630`, OPTIONS);

    expect(parse).toMatchObject({ gtin14: GTIN, parse_status: 'parsed' });
    expect(parse?.lot).toEqual({ value: 'ABC123', status: 'parsed' });
    expect(parse?.dates).toEqual([
      {
        date_kind: 'use_by_or_expiry',
        raw_encoded_value: '270630',
        normalized_date: '2027-06-30',
        precision: 'day',
      },
    ]);
    expect(summary(parse?.elements ?? [])).toEqual(['01:parsed', '10:parsed', '17:parsed']);
  });

  it('reads a serial from a path qualifier', () => {
    const parse = parseDigitalLink(`https://example.com/01/${GTIN}/21/SN-42`, OPTIONS);

    expect(parse?.serial).toEqual({ value: 'SN-42', status: 'parsed' });
    expect(parse?.lot).toBeNull();
  });

  it('reads a link with no query string', () => {
    const parse = parseDigitalLink(`https://example.com/01/${GTIN}`, OPTIONS);

    expect(parse).toMatchObject({ gtin14: GTIN, parse_status: 'parsed', dates: [], lot: null });
    expect(parse?.elements).toEqual([{ ai: '01', raw_value: GTIN, status: 'parsed' }]);
  });

  it('allows path prefixes, a trailing slash and a fragment', () => {
    expect(parseDigitalLink(`https://example.com/p/01/${GTIN}/`, OPTIONS)?.gtin14).toBe(GTIN);
    expect(parseDigitalLink(`https://example.com/01/${GTIN}#top`, OPTIONS)?.gtin14).toBe(GTIN);
  });

  it('percent-decodes values', () => {
    const path = parseDigitalLink(`https://example.com/01/${GTIN}/10/AB%2FC%20D`, OPTIONS);
    const query = parseDigitalLink(`https://example.com/01/${GTIN}?10=X%26Y`, OPTIONS);

    expect(path?.lot?.value).toBe('AB/C D');
    expect(query?.lot?.value).toBe('X&Y');
  });

  it('marks a value with a broken percent escape invalid instead of throwing', () => {
    const parse = parseDigitalLink(`https://example.com/01/${GTIN}/10/%E0%A4%A`, OPTIONS);

    expect(summary(parse?.elements ?? [])).toEqual(['01:parsed', '10:invalid']);
    expect(parse?.lot).toBeNull();
    expect(parse?.parse_status).toBe('ambiguous');
  });

  it('marks a decoded GS invalid', () => {
    const parse = parseDigitalLink(`https://example.com/01/${GTIN}/10/A%1DB`, OPTIONS);

    expect(parse?.elements[1]?.status).toBe('invalid');
  });

  it('never makes a delimited element ambiguous because of a missing separator', () => {
    const parse = parseDigitalLink(`https://example.com/01/${GTIN}/10/LASTONE`, {
      separatorTrusted: false,
    });

    expect(parse?.lot?.status).toBe('parsed');
  });

  it('still applies maximum lengths', () => {
    const parse = parseDigitalLink(`https://example.com/01/${GTIN}/10/${'A'.repeat(21)}`, OPTIONS);

    expect(parse?.lot?.status).toBe('ambiguous');
    expect(parse?.parse_status).toBe('ambiguous');
  });

  it('rejects a GTIN with a wrong check digit', () => {
    const parse = parseDigitalLink(`https://example.com/01/${BAD_GTIN}?17=270630`, OPTIONS);

    expect(parse?.gtin14).toBeNull();
    expect(parse?.parse_status).toBe('invalid');
  });

  it('marks a GTIN that is not 14 digits invalid', () => {
    const parse = parseDigitalLink('https://example.com/01/36000291452', OPTIONS);

    expect(parse?.gtin14).toBeNull();
    expect(parse?.parse_status).toBe('invalid');
  });

  it('marks an impossible query date invalid', () => {
    const parse = parseDigitalLink(`https://example.com/01/${GTIN}?17=270230`, OPTIONS);

    expect(parse?.dates).toEqual([]);
    expect(parse?.parse_status).toBe('ambiguous');
  });

  it('ignores non-numeric query keys and calls unknown numeric ones ambiguous', () => {
    const ignored = parseDigitalLink(`https://example.com/01/${GTIN}?utm_source=x&linkType=pip`);
    const unknown = parseDigitalLink(`https://example.com/01/${GTIN}?99=x`);

    expect(ignored?.parse_status).toBe('parsed');
    expect(ignored?.elements).toHaveLength(1);
    expect(unknown?.parse_status).toBe('ambiguous');
    expect(unknown?.elements).toHaveLength(1);
  });

  it('calls a path qualifier it does not know ambiguous', () => {
    const unknown = parseDigitalLink(`https://example.com/01/${GTIN}/99/x/10/LOT`);
    const dangling = parseDigitalLink(`https://example.com/01/${GTIN}/10`);

    expect(unknown?.parse_status).toBe('ambiguous');
    expect(unknown?.lot).toBeNull();
    expect(dangling?.parse_status).toBe('ambiguous');
  });

  it('returns null when there is no /01/<digits> segment', () => {
    expect(parseDigitalLink('https://example.com/promo')).toBeNull();
    expect(parseDigitalLink('https://example.com/')).toBeNull();
    expect(parseDigitalLink('https://example.com/01')).toBeNull();
    expect(parseDigitalLink('https://example.com/01/abc')).toBeNull();
    expect(parseDigitalLink(`https://example.com/x?01=${GTIN}`)).toBeNull();
    expect(parseDigitalLink(`https://example.com/101/${GTIN}`)).toBeNull();
  });

  it('returns null, without throwing, for text that is not a URL', () => {
    expect(parseDigitalLink('')).toBeNull();
    expect(parseDigitalLink('not a url')).toBeNull();
    expect(parseDigitalLink('https://')).toBeNull();
    expect(parseDigitalLink('https://[::1/01/00036000291452')).toBeNull();
  });
});
