import { describe, expect, it } from 'vitest';
import { draftFromBarcodeDate, emptyManualDraft, toDateInput, withParts } from './dateDraft';

describe('withParts', () => {
  it('builds each precision and pads month and day', () => {
    const draft = emptyManualDraft();
    expect(withParts(draft, { precision: 'year', year: '2027' }).normalizedDate).toBe('2027');
    expect(withParts(draft, { precision: 'month', year: '2027', month: '6' }).normalizedDate).toBe(
      '2027-06',
    );
    expect(
      withParts(draft, { precision: 'day', year: '2027', month: '6', day: '5' }).normalizedDate,
    ).toBe('2027-06-05');
  });

  it('leaves missing parts empty so the schema can say what to write', () => {
    const draft = withParts(emptyManualDraft(), { precision: 'month', year: '2027' });
    expect(draft.normalizedDate).toBe('2027-');
  });

  it('keeps an impossible month as typed, for the schema to reject', () => {
    const draft = withParts(emptyManualDraft(), { precision: 'month', year: '2027', month: '13' });
    expect(draft.normalizedDate).toBe('2027-13');
  });
});

describe('draftFromBarcodeDate', () => {
  it('splits the decoded date and keeps where it came from', () => {
    const draft = draftFromBarcodeDate({
      date_kind: 'use_by_or_expiry',
      raw_encoded_value: '270600',
      normalized_date: '2027-06',
      precision: 'month',
    });
    expect(draft).toMatchObject({ year: '2027', month: '06', day: '', normalizedDate: '2027-06' });
    expect(toDateInput(draft)).toEqual({
      dateKind: 'use_by_or_expiry',
      precision: 'month',
      normalizedDate: '2027-06',
      rawEncodedValue: '270600',
      sourceType: 'barcode',
    });
  });
});

describe('toDateInput', () => {
  it('leaves rawEncodedValue out of a manual row', () => {
    const input = toDateInput(emptyManualDraft());
    expect(input).not.toHaveProperty('rawEncodedValue');
    expect(input.sourceType).toBe('manual_label');
  });
});
