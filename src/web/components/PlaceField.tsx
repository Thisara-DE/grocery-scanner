// The Location dropdown on the add page: one of the house places, or nothing chosen yet.
// Laid out like TextField, with its problem message underneath, joined for screen readers.

import { useId } from 'react';
import { PLACES } from '../../domain/places';

interface Props {
  /** The chosen place, or '' while none is chosen. */
  value: string;
  error?: string | undefined;
  onChange(place: string): void;
}

export function PlaceField({ value, error, onChange }: Props) {
  const selectId = useId();
  const errorId = useId();
  return (
    <div className="field">
      <label htmlFor={selectId}>Location</label>
      <select
        id={selectId}
        value={value}
        // Focus stays here after a place is picked, and the next scan often follows at once:
        // useScannerFocus hands its keys to the barcode field instead of the dropdown.
        data-pass-scans=""
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : errorId}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Choose a place…</option>
        {PLACES.map((place) => (
          <option key={place} value={place}>
            {place}
          </option>
        ))}
      </select>
      {error !== undefined && (
        <p id={errorId} className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}
