// Date words shared by the pages: "Best before Jun 2027", "Best before passed", and so on.
// A date's kind says what the label printed (best before, use by ...); the words never say
// whether food is safe or unsafe.

import type { DateKind, DatePrecision } from '../domain/gs1';
import type { PantryRow } from '../domain/view';

// A fixed locale, so a date reads the same on every device.
export const LOCALE = 'en-GB';

// `Record<DateKind, string>` makes the compiler list any kind that has no words yet, so a new
// kind in the domain cannot be forgotten here.
const KIND_LABELS: Record<DateKind, string> = {
  best_before: 'Best before',
  use_by: 'Use by',
  expiry: 'Expires',
  use_by_or_expiry: 'Use by / expiry',
  manufactured: 'Made',
  packed: 'Packed',
  sell_by: 'Sell by',
  other: 'Other date',
};

export function kindLabel(kind: DateKind): string {
  return KIND_LABELS[kind];
}

/** '2027-06-30' -> '30 Jun 2027', '2027-06' -> 'Jun 2027', '2027' -> '2027'. */
export function formatDate(normalizedDate: string, precision: DatePrecision): string {
  const year = Number(normalizedDate.slice(0, 4));
  const month = Number(normalizedDate.slice(5, 7));
  const day = Number(normalizedDate.slice(8, 10));
  // UTC on both sides, so the user's own time zone can never move the date by a day.
  const show = (options: Intl.DateTimeFormatOptions, date: Date) =>
    new Intl.DateTimeFormat(LOCALE, { timeZone: 'UTC', ...options }).format(date);

  if (precision === 'year' && /^\d{4}$/.test(normalizedDate)) return String(year);
  if (precision === 'month' && /^\d{4}-\d{2}$/.test(normalizedDate)) {
    return show({ month: 'short', year: 'numeric' }, new Date(Date.UTC(year, month - 1, 1)));
  }
  if (precision === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(normalizedDate)) {
    const date = new Date(Date.UTC(year, month - 1, day));
    return show({ day: 'numeric', month: 'short', year: 'numeric' }, date);
  }
  // Not the shape we expect: show it as recorded rather than guess.
  return normalizedDate;
}

/**
 * '2026-12-09' -> 'Dec 9': the month, then the day, for a sale's days. Read from the text parts
 * (no time zone can shift it). The shape is ours, "Mon D": en-GB would write "9 Dec", and since
 * 2024 spells September "Sept". A fixed en-US formatter gives the short month, so it is the same
 * on every device.
 */
const AD_DAY_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
});

export function formatAdDay(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (match === null) return isoDate;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  const parts = AD_DAY_FORMAT.formatToParts(date);
  const part = (type: 'month' | 'day') => parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('month')} ${part('day')}`;
}

/** "Best before Jun 2027": the kind, then the date written for its precision. */
export function describeDate(
  kind: DateKind,
  normalizedDate: string,
  precision: DatePrecision,
): string {
  return `${kindLabel(kind)} ${formatDate(normalizedDate, precision)}`;
}

/** The words for a row's date: "Best before Jun 2027", "Date unknown", ... */
export function dateLabel(row: PantryRow): string {
  if (row.earliest_date !== null) {
    const { date_kind, normalized_date, precision } = row.earliest_date;
    return describeDate(date_kind, normalized_date, precision);
  }
  if (row.date_unknown) return 'Date unknown';
  // Dates were recorded, but none says when to eat by (for example only a sell-by date).
  return 'No best before or use by date recorded';
}

/** The small badge after the date, or null when the date is far off. */
export function statusBadge(row: PantryRow): string | null {
  if (row.date_status === 'within_30_days') return 'Within 30 days';
  if (row.date_status === 'passed' && row.earliest_date !== null) {
    return `${kindLabel(row.earliest_date.date_kind)} passed`;
  }
  return null;
}
