import { describe, expect, it } from 'vitest';
import type { DateKind } from '../../domain/gs1';
import { readLabelDate, type LabelCandidate } from './labelDate';

const TODAY = '2026-12-14';

type Expected = [DateKind, 'day' | 'month', string];

function candidate([kind, precision, normalizedDate]: Expected): LabelCandidate {
  return { kind, precision, normalizedDate };
}

/** The candidates read from `text`, or null when it holds no acceptable date. */
function read(text: string, today = TODAY): LabelCandidate[] | null {
  return readLabelDate(text, today)?.candidates ?? null;
}

describe('readLabelDate: the dates a label can mean', () => {
  it.each<[string, Expected[]]>([
    ['BEST BY JUN 2027', [['best_before', 'month', '2027-06']]],
    ['JUN 27 2027', [['best_before', 'day', '2027-06-27']]],
    ['27 JUN 2027', [['best_before', 'day', '2027-06-27']]],
    ['2027 JUN 27', [['best_before', 'day', '2027-06-27']]],
    ['USE BY 06/30/27', [['use_by', 'day', '2027-06-30']]],
    ['06-30-2027', [['best_before', 'day', '2027-06-30']]],
    ['06.30.27', [['best_before', 'day', '2027-06-30']]],
    ['2027-06-30', [['best_before', 'day', '2027-06-30']]],
    ['06/2027', [['best_before', 'month', '2027-06']]],
    // Month first, as US labels are printed.
    ['06/07/27', [['best_before', 'day', '2027-06-07']]],
    // Two digits after a month can be a year or a day, so both are offered, month first.
    [
      'JUN 27',
      [
        ['best_before', 'month', '2027-06'],
        ['best_before', 'day', '2027-06-27'],
      ],
    ],
    [
      'EXP 06/27',
      [
        ['expiry', 'month', '2027-06'],
        ['expiry', 'day', '2027-06-27'],
      ],
    ],
    // December 2010 is too old, so only the day reading is left.
    ['12/10', [['best_before', 'day', '2026-12-10']]],
    ['27 JUN', [['best_before', 'day', '2027-06-27']]],
    // With no year the date is the first one not more than 90 days before today.
    ['JAN 05', [['best_before', 'day', '2027-01-05']]],
    ['DEC 01', [['best_before', 'day', '2026-12-01']]],
    ['SEP 20', [['best_before', 'day', '2026-09-20']]], // 85 days past
    ['SEP 10', [['best_before', 'day', '2027-09-10']]], // 95 days past
    // 29 February 2027 does not exist, so only the month reading is left.
    ['FEB 29', [['best_before', 'month', '2029-02']]],
    // O is read as 0 inside the digits of a date.
    ['BEST BY JUN 2O27', [['best_before', 'month', '2027-06']]],
    ['O6/3O/27', [['best_before', 'day', '2027-06-30']]],
    ['LOT 4412A\nBEST BY\nJUN 2027', [['best_before', 'month', '2027-06']]],
    [
      'MFG 01/15/2026 EXP 01/15/2028',
      [
        ['manufactured', 'day', '2026-01-15'],
        ['expiry', 'day', '2028-01-15'],
      ],
    ],
  ])('reads %j', (text, expected) => {
    expect(read(text)).toEqual(expected.map(candidate));
  });
});

describe('readLabelDate: cases found in review', () => {
  it.each<[string, Expected[]]>([
    // BB is a kind word, not a number, even though B can stand for 8 inside a date.
    ['BB JUN 2027', [['best_before', 'month', '2027-06']]],
    [
      'BB JUN 27',
      [
        ['best_before', 'month', '2027-06'],
        ['best_before', 'day', '2027-06-27'],
      ],
    ],
    // Full month names, and the common SEPT.
    ['BEST BY JUNE 2027', [['best_before', 'month', '2027-06']]],
    ['SEPT 2027', [['best_before', 'month', '2027-09']]],
    ['27 SEPTEMBER 2027', [['best_before', 'day', '2027-09-27']]],
    // Decimals on a label are not dates; a real date next to them still is.
    ['NET WT 1.25 LB BEST BY JUN 2027', [['best_before', 'month', '2027-06']]],
    ['12.5 OZ 3.15 6.2 1.7 BEST BY JUN 2027', [['best_before', 'month', '2027-06']]],
    // The usual US way to write a date has a comma before the year.
    ['BEST BY JUN 27, 2027', [['best_before', 'day', '2027-06-27']]],
    ['JUN 27,2027', [['best_before', 'day', '2027-06-27']]],
    // A look-alike letter in the year, and a kind word before a year-first date.
    ['2O27-06-30', [['best_before', 'day', '2027-06-30']]],
    ['EXP 2027-06-30', [['expiry', 'day', '2027-06-30']]],
  ])('reads %j', (text, expected) => {
    expect(read(text)).toEqual(expected.map(candidate));
  });
});

describe('readLabelDate: stamps with no space before or after the month', () => {
  it.each<[string, Expected[]]>([
    ['12JUN2027', [['best_before', 'day', '2027-06-12']]],
    ['JUN2027', [['best_before', 'month', '2027-06']]],
    // Day, month, two-digit year with no spaces is read as that; "27 JUN 27" gives the same day.
    ['27JUN27', [['best_before', 'day', '2027-06-27']]],
    ['27 JUN 27', [['best_before', 'day', '2027-06-27']]],
    ['BEST BY JUN2027', [['best_before', 'month', '2027-06']]],
  ])('reads %j', (text, expected) => {
    expect(read(text)).toEqual(expected.map(candidate));
  });
});

describe('readLabelDate: look-alike letters at the edge of a date', () => {
  // The S of EXPIRES (or the B of BB) can pass for a digit; it must not make "S JUN 2027" a date
  // that fails the whole-word check and hides the real "JUN 2027".
  it.each<[string, Expected[]]>([
    ['EXPIRES JUN 2027', [['expiry', 'month', '2027-06']]],
    ['EXPIRES DEC 2027', [['expiry', 'month', '2027-12']]],
    ['BEST BY JUN 2027', [['best_before', 'month', '2027-06']]],
  ])('reads %j', (text, expected) => {
    expect(read(text)).toEqual(expected.map(candidate));
  });

  // Real digits glued to a date are not rescued (see the null table): a number run into the day
  // is not a day, and two dates run together with a dash are not read either.
  it.each(['LOT 412 JUN 2027', '0412 JUN 2027', '06/30/27-06/30/28'])(
    'gives null for %j',
    (text) => {
      expect(readLabelDate(text, TODAY)).toBeNull();
    },
  );
});

describe('readLabelDate: dates stay on their own line', () => {
  it.each<[string, Expected[]]>([
    // A number at the end of one line is not the day of a month on the next.
    ['LOT 12\nJUN 2027', [['best_before', 'month', '2027-06']]],
    ['0412 06\nJUN 2027', [['best_before', 'month', '2027-06']]],
    // A kind word may still be on an earlier line than its date, even split in two.
    ['USE BY\nJUN 2027', [['use_by', 'month', '2027-06']]],
    ['LOT 7\nUSE\nBY\n06/30/27', [['use_by', 'day', '2027-06-30']]],
  ])('reads %j', (text, expected) => {
    expect(read(text)).toEqual(expected.map(candidate));
  });
});

describe('readLabelDate: the kind word before a date', () => {
  it.each<[string, DateKind]>([
    ['BEST BEFORE', 'best_before'],
    ['BEST BY', 'best_before'],
    ['BEST IF USED BY', 'best_before'],
    ['BB', 'best_before'],
    ['USE BY', 'use_by'],
    ['SELL BY', 'sell_by'],
    ['EXP', 'expiry'],
    ['EXPIRES', 'expiry'],
    ['PACKED ON', 'packed'],
    ['PACKED', 'packed'],
    ['PKD', 'packed'],
    ['EXPIRATION', 'expiry'],
    ['EXPIRY', 'expiry'],
    ['MFG', 'manufactured'],
    ['MANUFACTURED', 'manufactured'],
    ['best before', 'best_before'],
    ['sell by', 'sell_by'],
    ['Mfg', 'manufactured'],
  ])('%s gives %s', (word, kind) => {
    expect(read(`${word} 06/30/27`)).toEqual([candidate([kind, 'day', '2027-06-30'])]);
  });

  it.each<[string, DateKind, string]>([
    ['PACKED 06/30/26', 'packed', '2026-06-30'],
    ['EXPIRATION 06/30/27', 'expiry', '2027-06-30'],
    ['EXPIRY 06/30/27', 'expiry', '2027-06-30'],
    ['EXPIRES 06/30/27', 'expiry', '2027-06-30'],
  ])('reads %j as %s', (text, kind, date) => {
    expect(read(text)).toEqual([candidate([kind, 'day', date])]);
  });

  it('uses best_before when no kind word comes before the date', () => {
    expect(read('06/30/27 USE BY')).toEqual([candidate(['best_before', 'day', '2027-06-30'])]);
  });
});

describe('readLabelDate: text with no acceptable date', () => {
  it.each([
    ['empty text', ''],
    ['a day that does not exist', 'JUN 45'],
    ['a year alone', '2027'],
    ['a month too long ago', 'JUN 2010'],
    ['a date too far ahead', '06/30/2040'],
    ['a month 13', '13/2027'],
    ['30 February', '02/30/27'],
    ['29 February in a year with no 29 February', '29 FEB'],
    ['digits with no separators', '20270630'],
    ['a Julian code', '27165'],
    ['a lot code', 'L27165 0412'],
    ['a letter that is not corrected', '1UN 2027'],
    ['a word that only starts with a month name', 'JUNK 2027'],
    ['a word that only starts with MAY', 'MAYO'],
    ['a weight with a decimal point', 'NET WT 12.5 OZ'],
    // A longer date that fails the whole-word check must not be rescued by a shorter one inside it.
    ['a date with a letter stuck on the end', 'USE BY 03/15/2028X'],
    ['a year cut short', '06/30/202'],
    ['a two-digit year with a letter after it', '06/30/28A'],
    ['a month and day with a year cut to one digit', '11/30/2'],
    ['a day, month and year with a letter after it', '27 JUN 2028X'],
    ['a word that only starts with a month name and has a year', 'JUNK2027'],
    ['MAYO and a number', 'MAYO 12'],
    ['DECAF and a year', 'DECAF 2027'],
    ['five different dates', '01/15/2027 02/15/2027 03/15/2027 04/15/2027 05/15/2027'],
  ])('gives null for %s', (_name, text) => {
    expect(readLabelDate(text, TODAY)).toBeNull();
  });
});

describe('readLabelDate: how many dates', () => {
  it('keeps four different dates', () => {
    expect(read('01/15/2027 02/15/2027 03/15/2027 04/15/2027')).toHaveLength(4);
  });

  it('counts a date printed twice once', () => {
    expect(read('EXP 06/30/27 EXP 06/30/27')).toEqual([candidate(['expiry', 'day', '2027-06-30'])]);
  });
});

describe('readLabelDate: the plausible range', () => {
  it('accepts the two years before today and ten years after, to the day', () => {
    expect(read('12/14/2024')).toEqual([candidate(['best_before', 'day', '2024-12-14'])]);
    expect(read('12/14/2036')).toEqual([candidate(['best_before', 'day', '2036-12-14'])]);
    expect(read('12/13/2024')).toBeNull();
    expect(read('12/15/2036')).toBeNull();
  });

  it('accepts a month when any day of it is in range', () => {
    expect(read('12/2024')).toEqual([candidate(['best_before', 'month', '2024-12'])]);
    expect(read('11/2024')).toBeNull();
    expect(read('12/2036')).toEqual([candidate(['best_before', 'month', '2036-12'])]);
    expect(read('01/2037')).toBeNull();
  });
});

describe('readLabelDate: the text it returns', () => {
  it('makes runs of whitespace one space and trims', () => {
    expect(readLabelDate('  BEST  BY\n\tJUN 2027 ', TODAY)?.text).toBe('BEST BY JUN 2027');
  });

  it('cuts 400 characters with line breaks to one line of exactly 100', () => {
    const text = 'BEST BY JUN 2027\n' + 'XXXXXXXXX\n'.repeat(40).slice(0, 400 - 17);
    expect(text).toHaveLength(400);
    expect(text).toContain('\n');

    const result = readLabelDate(text, TODAY);

    expect(result?.text).toHaveLength(100);
    expect(result?.text).not.toContain('\n');
    expect(result?.text.startsWith('BEST BY JUN 2027 XXXXXXXXX')).toBe(true);
  });
});
