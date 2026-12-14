// What dates can the text read off a package label mean? "BEST BY JUN 2027" is one month,
// "JUN 27" could be a month (2027) or a day (the 27th), "12/10" is probably 10 December. This rule
// turns that text into the few readings that make sense, so the person can pick one. It is pure
// (no clock, no camera, no React): the caller passes today's date in. The text comes off a
// package, so it is data: nothing here logs it.

import type { DateKind } from '../../domain/gs1';

export interface LabelCandidate {
  kind: DateKind;
  precision: 'day' | 'month';
  normalizedDate: string;
}

export interface LabelReading {
  /** One to four dates the text can mean, in the order found; a month reading before a day reading of the same text. */
  candidates: LabelCandidate[];
  /** The text as read: runs of whitespace made one space, trimmed, cut to 100 characters. */
  text: string;
}

const MAX_CANDIDATES = 4;
/** The saved raw label text allows 100 characters (see `rawLabelText` in the date command). */
const MAX_TEXT_LENGTH = 100;
/** A printed date counts when it is within this window around today. */
const YEARS_BEFORE_TODAY = 2;
const YEARS_AFTER_TODAY = 10;
/** A day and month with no year may be this many days past, as a package may sit on the shelf. */
const DAYS_PAST_WITHOUT_YEAR = 90;

// --- Kind words ------------------------------------------------------------------------------

// Longer words first, so "BEST BEFORE" is not read as a shorter word inside it (and "EXPIRES" not as "EXP").
const KIND_WORDS: Array<[word: string, kind: DateKind]> = [
  ['BEST IF USED BY', 'best_before'],
  ['BEST BEFORE', 'best_before'],
  ['BEST BY', 'best_before'],
  ['BB', 'best_before'],
  ['USE BY', 'use_by'],
  ['SELL BY', 'sell_by'],
  ['EXPIRATION', 'expiry'],
  ['EXPIRES', 'expiry'],
  ['EXPIRY', 'expiry'],
  ['EXP', 'expiry'],
  ['PACKED ON', 'packed'],
  ['PACKED', 'packed'],
  ['PKD', 'packed'],
  ['MANUFACTURED', 'manufactured'],
  ['MFG', 'manufactured'],
];
// A line break may fall inside a kind word ("BEST\nBY"); the words of a kind word are joined by a space or one.
const KIND_WORD = new RegExp(
  `(${KIND_WORDS.map(([word]) => word.replace(/ /g, '[ \\n]')).join('|')})`,
  'g',
);
const DEFAULT_KIND: DateKind = 'best_before';

interface KindMark {
  end: number;
  kind: DateKind;
}

function findKindWords(upper: string): KindMark[] {
  const marks: KindMark[] = [];
  for (const match of upper.matchAll(KIND_WORD)) {
    const start = match.index;
    const end = start + match[0].length;
    if (!isStandalone(upper, start, end)) continue;
    const written = match[0].replace(/\n/g, ' ');
    const kind = KIND_WORDS.find(([word]) => word === written)?.[1] ?? DEFAULT_KIND;
    marks.push({ end, kind });
  }
  return marks;
}

/** The nearest kind word that ends before `position`, else best_before. */
function kindBefore(marks: KindMark[], position: number): DateKind {
  let kind = DEFAULT_KIND;
  for (const mark of marks) {
    if (mark.end <= position) kind = mark.kind;
  }
  return kind;
}

// --- Date patterns ---------------------------------------------------------------------------

// The spellings of each month, January first: the full name, the three-letter form, and SEPT.
const MONTH_SPELLINGS = [
  ['JANUARY', 'JAN'],
  ['FEBRUARY', 'FEB'],
  ['MARCH', 'MAR'],
  ['APRIL', 'APR'],
  ['MAY'],
  ['JUNE', 'JUN'],
  ['JULY', 'JUL'],
  ['AUGUST', 'AUG'],
  ['SEPTEMBER', 'SEPT', 'SEP'],
  ['OCTOBER', 'OCT'],
  ['NOVEMBER', 'NOV'],
  ['DECEMBER', 'DEC'],
];

// A digit, or a letter a camera often reads in its place. Only the digit parts of a date are
// allowed these, so words such as BEST or LOT are never turned into numbers.
const DIGIT = '[0-9OILSB]';
const SEPARATOR = '[/.-]';
// Longest first: the pattern would otherwise take JUN out of JUNE and then fail the whole-word check.
const MONTH_NAME = `(${MONTH_SPELLINGS.flat()
  .sort((a, b) => b.length - a.length)
  .join('|')})`;
const LOOK_ALIKES: Record<string, string> = { O: '0', I: '1', L: '1', S: '5', B: '8' };

/** One reading of a date; it may not be a real one yet, so check it with `isRealDate`. */
interface Guess {
  precision: 'day' | 'month';
  year: number;
  month: number;
  day: number; // 1 for a month reading
}

interface Today {
  year: number;
  month: number;
  day: number;
}

/** A digit part as a number; null when it holds no actual digit, such as "OI". */
function numberOf(part: string): number | null {
  if (!/[0-9]/.test(part)) return null;
  return Number(part.replace(/[OILSB]/g, (letter) => LOOK_ALIKES[letter] ?? letter));
}

function monthNumberOf(name: string): number {
  return MONTH_SPELLINGS.findIndex((spellings) => spellings.includes(name)) + 1;
}

/** A year as printed: two digits mean 20xx. */
function yearOf(part: string): number | null {
  const year = numberOf(part);
  if (year === null) return null;
  return part.length === 2 ? 2000 + year : year;
}

function dayGuess(year: number, month: number, day: number): Guess {
  return { precision: 'day', year, month, day };
}

function monthGuess(year: number, month: number): Guess {
  return { precision: 'month', year, month, day: 1 };
}

/**
 * A day and month with no year is the first such date not more than 90 days before today. The year
 * may not make a real date (29 February 2027): the guess is then dropped by `isRealDate`, not
 * moved to a year that has one.
 */
function dayWithoutYear(month: number, day: number, today: Today): Guess {
  const earliest = Date.UTC(today.year, today.month - 1, today.day - DAYS_PAST_WITHOUT_YEAR);
  // An impossible date such as 29 February rolls into March here, which is fine for the test.
  const thisYear = Date.UTC(today.year, month - 1, day) >= earliest;
  return dayGuess(thisYear ? today.year : today.year + 1, month, day);
}

/** Two digits after a month are a year or a day: offer the month reading first, then the day. */
function monthAndDay(month: number, second: string, today: Today): Guess[] {
  const number = numberOf(second);
  if (number === null) return [];
  const guesses: Guess[] = [];
  if (second.length === 2) guesses.push(monthGuess(2000 + number, month));
  guesses.push(dayWithoutYear(month, number, today));
  return guesses;
}

interface DatePattern {
  regex: RegExp;
  /** The readings of one match, from its first three capture groups ('' where a pattern has fewer). */
  read: (groups: [string, string, string], today: Today) => Guess[];
}

/** A day reading, or none when a part of it is not a number. */
function dayFrom(year: number | null, month: number | null, day: number | null): Guess[] {
  return year === null || month === null || day === null ? [] : [dayGuess(year, month, day)];
}

/** A month reading, or none when a part of it is not a number. */
function monthFrom(year: number | null, month: number | null): Guess[] {
  return year === null || month === null ? [] : [monthGuess(year, month)];
}

const pattern = (source: string, read: DatePattern['read']): DatePattern => ({
  regex: new RegExp(source, 'g'),
  read,
});

// Nothing here is a lookbehind: older iPhones cannot even load code that has one.
// A match must also stand alone (`isStandalone`), so "2027-06-30" is not read as "27-06-30".
const PATTERNS: DatePattern[] = [
  // 2027-06-30
  pattern(
    `(${DIGIT}{4})${SEPARATOR}(${DIGIT}{1,2})${SEPARATOR}(${DIGIT}{1,2})`,
    ([year, month, day]) => dayFrom(yearOf(year), numberOf(month), numberOf(day)),
  ),
  // 2027 JUN 27
  pattern(`(${DIGIT}{4}) ?${MONTH_NAME} ?(${DIGIT}{1,2})`, ([year, name, day]) =>
    dayFrom(yearOf(year), monthNumberOf(name), numberOf(day)),
  ),
  // 06/30/27, 06-30-2027, 06.30.27: month first
  pattern(
    `(${DIGIT}{1,2})${SEPARATOR}(${DIGIT}{1,2})${SEPARATOR}(${DIGIT}{4}|${DIGIT}{2})`,
    ([month, day, year]) => dayFrom(yearOf(year), numberOf(month), numberOf(day)),
  ),
  // JUN 27 2027, or JUN 27, 2027 as it is written in the US
  pattern(`${MONTH_NAME} ?(${DIGIT}{1,2})(?:, ?| )(${DIGIT}{4})`, ([name, day, year]) =>
    dayFrom(yearOf(year), monthNumberOf(name), numberOf(day)),
  ),
  // 27 JUN 2027
  pattern(`(${DIGIT}{1,2}) ?${MONTH_NAME} ?(${DIGIT}{4})`, ([day, name, year]) =>
    dayFrom(yearOf(year), monthNumberOf(name), numberOf(day)),
  ),
  // 27JUN27: only with no spaces, so "27 JUN" next to a number elsewhere is not turned into a year
  pattern(`(${DIGIT}{1,2})${MONTH_NAME}(${DIGIT}{2})`, ([day, name, year]) =>
    dayFrom(yearOf(year), monthNumberOf(name), numberOf(day)),
  ),
  // JUN 2027
  pattern(`${MONTH_NAME} ?(${DIGIT}{4})`, ([name, year]) =>
    monthFrom(yearOf(year), monthNumberOf(name)),
  ),
  // 06/2027
  pattern(`(${DIGIT}{1,2})${SEPARATOR}(${DIGIT}{4})`, ([month, year]) =>
    monthFrom(yearOf(year), numberOf(month)),
  ),
  // JUN 27: the year 2027 or the 27th
  pattern(`${MONTH_NAME} ?(${DIGIT}{1,2})`, ([name, second], today) =>
    monthAndDay(monthNumberOf(name), second, today),
  ),
  // 27 JUN
  pattern(`(${DIGIT}{1,2}) ?${MONTH_NAME}`, ([day, name], today) => {
    const dayNumber = numberOf(day);
    return dayNumber === null ? [] : [dayWithoutYear(monthNumberOf(name), dayNumber, today)];
  }),
  // 06/27: June 2027 or the 27th of June. Slash and two digits only: 12.5 OZ is a weight, not a date.
  pattern(`(${DIGIT}{2})/(${DIGIT}{2})`, ([month, second], today) => {
    const monthNumber = numberOf(month);
    return monthNumber === null ? [] : monthAndDay(monthNumber, second, today);
  }),
];

/** True when the letters or digits next to the match are not part of it ("A06/30/27" is not a date). */
function isStandalone(upper: string, start: number, end: number): boolean {
  const word = /[A-Z0-9]/;
  return !word.test(upper[start - 1] ?? '') && !word.test(upper[end] ?? '');
}

/**
 * True when a date separator joins the match to more digits ("11/30/2": the "11/30" is the front of
 * a date cut short, not a date). Only a plain digit counts, so "06/30/27-OZ" still reads.
 */
function joinsMoreDigits(upper: string, start: number, end: number): boolean {
  const separator = /[/.-]/;
  const digit = /[0-9]/;
  const after = separator.test(upper[end] ?? '') && digit.test(upper[end + 1] ?? '');
  const before = separator.test(upper[start - 1] ?? '') && digit.test(upper[start - 2] ?? '');
  return after || before;
}

/**
 * True when every side of the match that touches a letter or digit does so with a look-alike
 * letter ("S JUN 2027" in "EXPIRES JUN 2027": that S is the end of a word, not the day 5). Such a
 * match is a misreading, not a date cut short, so it must not hide the real date inside it.
 */
function touchesWordWithLookAlike(upper: string, start: number, end: number): boolean {
  const word = /[A-Z0-9]/;
  const lookAlikeLetter = /[OILSB]/;
  const startTouches = word.test(upper[start - 1] ?? '');
  const endTouches = word.test(upper[end] ?? '');
  return (
    (!startTouches || lookAlikeLetter.test(upper[start] ?? '')) &&
    (!endTouches || lookAlikeLetter.test(upper[end - 1] ?? ''))
  );
}

interface Found {
  start: number;
  end: number;
  /** Empty for a match that did not stand alone: it is only there to use up its text. */
  guesses: Guess[];
}

/**
 * Every date-shaped piece of text, left to right. Where patterns overlap ("JUN 27 2027" also holds
 * "JUN 27") the longest match wins, and its span is used up. This is decided before the calendar
 * check, so "02/30/27" is not rescued as "02/30" (a day) by dropping the year. A match that does
 * not stand alone ("27 JUN 2028X") uses up its span too, so a shorter date inside it ("27 JUN") is
 * not rescued either. The exception is a match whose only fault is a look-alike letter at its
 * edge (see `touchesWordWithLookAlike`).
 */
function findDates(upper: string, today: Today): Found[] {
  const all: Found[] = [];
  for (const { regex, read } of PATTERNS) {
    for (const match of upper.matchAll(regex)) {
      const start = match.index;
      const end = start + match[0].length;
      const joined = joinsMoreDigits(upper, start, end);
      if (joined || !isStandalone(upper, start, end)) {
        if (joined || !touchesWordWithLookAlike(upper, start, end)) {
          all.push({ start, end, guesses: [] });
        }
        continue;
      }
      const groups: [string, string, string] = [match[1] ?? '', match[2] ?? '', match[3] ?? ''];
      const guesses = read(groups, today);
      // A match with no reading ("BB JUN": BB is not a number) must not use up the text of a real one.
      if (guesses.length > 0) all.push({ start, end, guesses });
    }
  }

  const longestFirst = [...all].sort(
    (a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start,
  );
  const kept: Found[] = [];
  for (const found of longestFirst) {
    if (!kept.some((other) => found.start < other.end && other.start < found.end)) kept.push(found);
  }
  return kept.filter((found) => found.guesses.length > 0).sort((a, b) => a.start - b.start);
}

// --- Calendar and range checks ---------------------------------------------------------------

function daysInMonth(year: number, month: number): number {
  // Day 0 of the next month is the last day of this one (and Date knows leap years).
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function isRealDate({ year, month, day }: Guess): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

const two = (n: number): string => String(n).padStart(2, '0');

function normalized({ precision, year, month, day }: Guess): string {
  const yearMonth = `${String(year).padStart(4, '0')}-${two(month)}`;
  return precision === 'month' ? yearMonth : `${yearMonth}-${two(day)}`;
}

/**
 * Whether the date is within the window around today. A month counts when any day of it does.
 * 'YYYY-MM-DD' text sorts in date order, so the bounds are compared as text.
 */
function isInRange(guess: Guess, lowest: string, highest: string): boolean {
  const yearMonth = normalized({ ...guess, precision: 'month' });
  const first = `${yearMonth}-01`;
  const last = `${yearMonth}-${two(daysInMonth(guess.year, guess.month))}`;
  return guess.precision === 'month'
    ? last >= lowest && first <= highest
    : normalized(guess) >= lowest && normalized(guess) <= highest;
}

function parseToday(today: string): Today {
  return {
    year: Number(today.slice(0, 4)),
    month: Number(today.slice(5, 7)),
    day: Number(today.slice(8, 10)),
  };
}

/**
 * Reads the dates in text taken from a label. `today` is 'YYYY-MM-DD'. Returns null when the text
 * holds no acceptable date, or more than four. A date is read within one line of the text; only a
 * kind word ("BEST BY") may be on an earlier line than its date.
 */
export function readLabelDate(text: string, today: string): LabelReading | null {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  // Spaces inside a line are made one; the line breaks stay, so no date pattern can cross one.
  const upper = text
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n')
    .toUpperCase();
  const now = parseToday(today);
  const lowest = `${now.year - YEARS_BEFORE_TODAY}${today.slice(4)}`;
  const highest = `${now.year + YEARS_AFTER_TODAY}${today.slice(4)}`;

  const kindWords = findKindWords(upper);
  const candidates: LabelCandidate[] = [];
  for (const found of findDates(upper, now)) {
    const kind = kindBefore(kindWords, found.start);
    for (const guess of found.guesses) {
      if (!isRealDate(guess) || !isInRange(guess, lowest, highest)) continue;
      const candidate: LabelCandidate = {
        kind,
        precision: guess.precision,
        normalizedDate: normalized(guess),
      };
      // The same date printed twice (a label and a lid) is one date, not two to choose between.
      const repeated = candidates.some(
        (other) =>
          other.kind === candidate.kind &&
          other.precision === candidate.precision &&
          other.normalizedDate === candidate.normalizedDate,
      );
      if (!repeated) candidates.push(candidate);
    }
  }

  if (candidates.length === 0 || candidates.length > MAX_CANDIDATES) return null;
  return { candidates, text: oneLine.slice(0, MAX_TEXT_LENGTH) };
}
