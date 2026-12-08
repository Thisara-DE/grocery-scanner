// A date row as the person edits it: kind, precision and the year / month / day they typed.
// `normalizedDate` is worked out from those parts every time one changes, so the command can
// carry it as it is. Nothing here judges the date; the command schema does that.

import type { DateInputSchema } from '../domain/commands';
import type { DateKind, DatePrecision, Gs1Date } from '../domain/gs1';
import type { z } from 'zod';

export interface DateDraft {
  /** Stable React key, so removing a row does not hand its typing to the next one. */
  key: string;
  kind: DateKind;
  precision: DatePrecision;
  year: string;
  month: string;
  day: string;
  /** '2027-06' and so on; may be unfinished or impossible while the person is still typing. */
  normalizedDate: string;
  sourceType: 'barcode' | 'manual_label';
  /** The digits the barcode held (for example '270600'), only on a row that came from one. */
  rawEncodedValue?: string;
}

type DateParts = Pick<DateDraft, 'kind' | 'precision' | 'year' | 'month' | 'day'>;

let keyCounter = 0;
const nextKey = () => `date-${++keyCounter}`;

const pad2 = (text: string) => (text === '' ? '' : text.padStart(2, '0'));

function normalizedFrom({ precision, year, month, day }: DateParts): string {
  if (precision === 'year') return year;
  if (precision === 'month') return `${year}-${pad2(month)}`;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** A copy of `draft` with some parts changed and `normalizedDate` brought up to date. */
export function withParts(draft: DateDraft, changes: Partial<DateParts>): DateDraft {
  const next = { ...draft, ...changes };
  return { ...next, normalizedDate: normalizedFrom(next) };
}

/** A blank row for a date the person reads off the label. */
export function emptyManualDraft(): DateDraft {
  return withParts(
    {
      key: nextKey(),
      kind: 'best_before',
      precision: 'day',
      year: '',
      month: '',
      day: '',
      normalizedDate: '',
      sourceType: 'manual_label',
    },
    {},
  );
}

/** A row filled in from a date the barcode carried. */
export function draftFromBarcodeDate(date: Gs1Date): DateDraft {
  return {
    key: nextKey(),
    kind: date.date_kind,
    precision: date.precision,
    year: date.normalized_date.slice(0, 4),
    month: date.normalized_date.slice(5, 7),
    day: date.normalized_date.slice(8, 10),
    normalizedDate: date.normalized_date,
    sourceType: 'barcode',
    rawEncodedValue: date.raw_encoded_value,
  };
}

/** True once every part this precision needs has something in it. */
export function isComplete(draft: DateDraft): boolean {
  if (draft.year === '') return false;
  if (draft.precision !== 'year' && draft.month === '') return false;
  return draft.precision !== 'day' || draft.day !== '';
}

/** The row in the shape the add command takes (checked later by the schema). */
export function toDateInput(draft: DateDraft): z.input<typeof DateInputSchema> {
  return {
    dateKind: draft.kind,
    precision: draft.precision,
    normalizedDate: draft.normalizedDate,
    ...(draft.rawEncodedValue === undefined ? {} : { rawEncodedValue: draft.rawEncodedValue }),
    sourceType: draft.sourceType,
  };
}
