// The printed dates of one item: a row each. A row typed by hand has kind, precision, then the
// numbers that precision needs. A row decoded from a barcode is shown as text and can only be
// removed: it is recorded as what the barcode held, so it must not be edited. To correct one, the
// person removes it and adds a row by hand.

import { DateInputSchema } from '../../domain/commands';
import {
  DATE_KIND_VALUES,
  DATE_PRECISION_VALUES,
  type DateKind,
  type DatePrecision,
} from '../../domain/gs1';
import { emptyManualDraft, isComplete, toDateInput, withParts, type DateDraft } from '../dateDraft';
import { describeDate, kindLabel } from '../dates';

const PRECISION_LABELS = { day: 'Day', month: 'Month', year: 'Year' } as const;

// "Use by / expiry" is the barcode's own wording (GS1 does not say which of the two it is), so a
// person typing from the label is never offered it.
const MANUAL_KINDS: readonly DateKind[] = DATE_KIND_VALUES.filter(
  (kind) => kind !== 'use_by_or_expiry',
);

/** What is wrong with a finished row, or undefined. An unfinished row is not nagged about. */
function liveProblem(row: DateDraft): string | undefined {
  if (!isComplete(row)) return undefined;
  const result = DateInputSchema.safeParse(toDateInput(row));
  return result.success ? undefined : result.error.issues[0]?.message;
}

/** Digits only, so a stray letter can never become part of a date. */
const digits = (text: string) => text.replace(/\D/g, '');

interface Props {
  rows: DateDraft[];
  onChange: (rows: DateDraft[]) => void;
  /** Messages from the whole-form check, by row number (0 is the first row). */
  errors?: Readonly<Record<number, string>>;
}

export function DateFields({ rows, onChange, errors = {} }: Props) {
  const update = (index: number, next: DateDraft) =>
    onChange(rows.map((row, i) => (i === index ? next : row)));

  return (
    <div className="date-rows">
      {rows.map((row, index) => {
        const label = `Date ${index + 1}`;
        const removeButton = (
          <button
            type="button"
            className="secondary"
            aria-label={`Remove date ${index + 1}`}
            onClick={() => onChange(rows.filter((_, i) => i !== index))}
          >
            Remove
          </button>
        );

        if (row.sourceType === 'barcode') {
          return (
            <fieldset key={row.key} className="date-row">
              <legend>{label}</legend>
              <p className="date-text">
                {describeDate(row.kind, row.normalizedDate, row.precision)}
              </p>
              <p className="note">Read from the barcode</p>
              {removeButton}
              {errors[index] !== undefined && (
                <p className="field-error" role="alert">
                  {errors[index]}
                </p>
              )}
            </fieldset>
          );
        }

        const problem = errors[index] ?? liveProblem(row);
        return (
          <fieldset key={row.key} className="date-row">
            <legend>{label}</legend>
            <label>
              Kind
              <select
                value={row.kind}
                onChange={(event) =>
                  update(index, withParts(row, { kind: event.target.value as DateKind }))
                }
              >
                {MANUAL_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {kindLabel(kind)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Precision
              <select
                value={row.precision}
                onChange={(event) =>
                  update(index, withParts(row, { precision: event.target.value as DatePrecision }))
                }
              >
                {DATE_PRECISION_VALUES.map((precision) => (
                  <option key={precision} value={precision}>
                    {PRECISION_LABELS[precision]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Year
              <input
                type="text"
                inputMode="numeric"
                value={row.year}
                onChange={(event) =>
                  update(index, withParts(row, { year: digits(event.target.value) }))
                }
              />
            </label>
            {row.precision !== 'year' && (
              <label>
                Month
                <input
                  type="text"
                  inputMode="numeric"
                  value={row.month}
                  onChange={(event) =>
                    update(index, withParts(row, { month: digits(event.target.value) }))
                  }
                />
              </label>
            )}
            {row.precision === 'day' && (
              <label>
                Day
                <input
                  type="text"
                  inputMode="numeric"
                  value={row.day}
                  onChange={(event) =>
                    update(index, withParts(row, { day: digits(event.target.value) }))
                  }
                />
              </label>
            )}
            {removeButton}
            {problem !== undefined && (
              <p className="field-error" role="alert">
                {problem}
              </p>
            )}
          </fieldset>
        );
      })}
      <button
        type="button"
        className="secondary"
        onClick={() => onChange([...rows, emptyManualDraft()])}
      >
        Add a date
      </button>
    </div>
  );
}
