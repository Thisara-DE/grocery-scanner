// The printed dates of one item: a row each, with kind, precision, then the numbers that
// precision needs. A row from a barcode may be edited or removed like any other.

import { DateInputSchema } from '../../domain/commands';
import {
  DATE_KIND_VALUES,
  DATE_PRECISION_VALUES,
  type DateKind,
  type DatePrecision,
} from '../../domain/gs1';
import { emptyManualDraft, isComplete, toDateInput, withParts, type DateDraft } from '../dateDraft';
import { kindLabel } from '../dates';

const PRECISION_LABELS = { day: 'Day', month: 'Month', year: 'Year' } as const;

// The scanner's own wording for "use by or expiry" is only meaningful when it came from a
// barcode, so a person typing from the label is never offered it.
function kindsFor(row: DateDraft): readonly DateKind[] {
  return row.sourceType === 'barcode'
    ? DATE_KIND_VALUES
    : DATE_KIND_VALUES.filter((kind) => kind !== 'use_by_or_expiry');
}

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
        const problem = errors[index] ?? liveProblem(row);
        const label = `Date ${index + 1}`;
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
                {kindsFor(row).map((kind) => (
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
                  update(
                    index,
                    withParts(row, {
                      precision: event.target.value as DatePrecision,
                    }),
                  )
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
            <button
              type="button"
              className="secondary"
              aria-label={`Remove date ${index + 1}`}
              onClick={() => onChange(rows.filter((_, i) => i !== index))}
            >
              Remove
            </button>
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
