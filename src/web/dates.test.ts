import { describe, expect, it } from 'vitest';
import { DATE_KIND_VALUES } from '../domain/gs1';
import { describeDate, formatAdDay, formatDate, kindLabel } from './dates';

describe('kindLabel', () => {
  it.each([
    ['best_before', 'Best before'],
    ['use_by', 'Use by'],
    ['expiry', 'Expires'],
    ['use_by_or_expiry', 'Use by / expiry'],
    ['manufactured', 'Made'],
    ['packed', 'Packed'],
    ['sell_by', 'Sell by'],
    ['other', 'Other date'],
  ] as const)('calls %s "%s"', (kind, label) => {
    expect(kindLabel(kind)).toBe(label);
  });

  it('has a label for every date kind', () => {
    for (const kind of DATE_KIND_VALUES) expect(kindLabel(kind)).not.toBe('');
  });
});

describe('formatDate and describeDate', () => {
  it('writes a date at each precision', () => {
    expect(formatDate('2027-06-30', 'day')).toBe('30 Jun 2027');
    expect(formatDate('2027-06', 'month')).toBe('Jun 2027');
    expect(formatDate('2027', 'year')).toBe('2027');
  });

  it('shows text that does not fit its precision as recorded', () => {
    expect(formatDate('2027-06', 'day')).toBe('2027-06');
  });

  it('joins the kind and the date', () => {
    expect(describeDate('best_before', '2027-06', 'month')).toBe('Best before Jun 2027');
  });
});

describe('formatAdDay', () => {
  it('writes the month first, then the day', () => {
    expect(formatAdDay('2026-12-09')).toBe('Dec 9');
    expect(formatAdDay('2027-01-31')).toBe('Jan 31');
  });

  it('writes September as Sep, not the en-GB Sept', () => {
    expect(formatAdDay('2026-09-09')).toBe('Sep 9');
  });

  it('shows text that is not a date as it is', () => {
    expect(formatAdDay('soon')).toBe('soon');
  });
});
