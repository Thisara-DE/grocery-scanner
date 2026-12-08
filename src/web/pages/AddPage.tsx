// The add-groceries page: scan or type a barcode, check the product, enter quantity, location and
// the printed dates, then confirm. The entry is deliberately NOT a <form>: a scanner presses Enter
// after every code, and Enter must never save. Only the Confirm button saves.

import { useId, useMemo } from 'react';
import { Link } from 'react-router';
import type { AddMode } from '../addEntry';
import { BarcodeField } from '../components/BarcodeField';
import { DateFields } from '../components/DateFields';
import { ProductFields } from '../components/ProductFields';
import { TextField } from '../components/TextField';
import { useAddEntry } from '../useAddEntry';
import { useScannerFocus } from '../useScannerFocus';
import { usePantry } from '../usePantry';

const MODES: { value: AddMode; label: string }[] = [
  { value: 'purchase', label: 'Add purchase' },
  { value: 'initial_count', label: 'Initial pantry count' },
];

export function AddPage() {
  const add = useAddEntry();
  useScannerFocus(add.barcodeRef);
  const { snapshot } = usePantry();
  const locationListId = useId();
  const { entry, errors, outcome } = add;

  // Places that already hold stock, offered as suggestions (the field still takes any text).
  const knownLocations = useMemo(
    () => [...new Set((snapshot?.stock ?? []).map((stock) => stock.location))].sort(),
    [snapshot],
  );

  return (
    <>
      <header className="page-header">
        <h1>Add groceries</h1>
        <Link className="button secondary" to="/">
          Back to the pantry
        </Link>
      </header>

      <fieldset className="mode">
        <legend>What are you adding?</legend>
        {MODES.map(({ value, label }) => (
          <label key={value} className="choice">
            <input
              type="radio"
              name="mode"
              value={value}
              checked={add.mode === value}
              onChange={() => add.setMode(value)}
            />
            {label}
          </label>
        ))}
      </fieldset>

      <TextField
        label="Location"
        list={locationListId}
        value={add.location}
        error={errors?.location}
        onChange={(event) => add.setLocation(event.target.value)}
      />
      <datalist id={locationListId}>
        {knownLocations.map((location) => (
          <option key={location} value={location} />
        ))}
      </datalist>

      <BarcodeField inputRef={add.barcodeRef} onScan={(raw) => void add.scan(raw)} />
      <button
        type="button"
        className="secondary"
        disabled={entry !== null || add.looking}
        onClick={add.startManual}
      >
        Add an item without a barcode
      </button>
      {add.looking && <p role="status">Looking up the barcode…</p>}
      {add.notice !== null && <p role="status">{add.notice}</p>}

      {entry !== null && (
        <section className="entry" aria-label="Item">
          <ProductFields
            product={entry.product}
            onChange={(product) => add.edit({ product })}
            errors={errors ?? {}}
          />
          <TextField
            label="Quantity"
            type="number"
            inputMode="numeric"
            min="1"
            max="999"
            step="1"
            value={entry.quantity}
            error={errors?.quantity}
            onChange={(event) => add.edit({ quantity: event.target.value })}
          />
          <TextField
            label="Lot"
            value={entry.lot}
            error={errors?.lot}
            onChange={(event) => add.edit({ lot: event.target.value, lotNeedsCheck: false })}
          />
          {entry.lotNeedsCheck && <p className="note">Check the lot against the label</p>}
          {add.mode === 'purchase' && (
            <TextField
              label="Purchase date"
              type="date"
              value={entry.purchaseDate}
              error={errors?.purchaseDate}
              onChange={(event) => add.edit({ purchaseDate: event.target.value })}
            />
          )}

          <h2>Printed dates</h2>
          <DateFields
            rows={entry.dates}
            errors={errors?.dateRows}
            // A row means the label has a date, so the box saying it has none is cleared.
            onChange={(dates) =>
              add.edit({ dates, noDate: dates.length > 0 ? false : entry.noDate })
            }
          />
          {errors?.dates !== undefined && <p className="field-error">{errors.dates}</p>}
          {entry.dates.length === 0 && (
            <label className="choice">
              <input
                type="checkbox"
                checked={entry.noDate}
                onChange={(event) => add.edit({ noDate: event.target.checked })}
              />
              No readable date
            </label>
          )}

          {errors?.other.map((message) => (
            <p key={message} className="field-error">
              {message}
            </p>
          ))}
          {add.saveError !== null && (
            <p className="field-error" role="alert">
              {add.saveError}
            </p>
          )}
          <div className="actions">
            <button type="button" disabled={add.saving} onClick={() => void add.confirm()}>
              Confirm
            </button>
            <button
              type="button"
              className="secondary"
              disabled={add.saving}
              onClick={add.clearItem}
            >
              Clear item
            </button>
          </div>
        </section>
      )}

      {outcome?.type === 'saved' && (
        <div className="saved">
          <p role="status">{outcome.message}</p>
          <button
            type="button"
            className="secondary"
            disabled={add.undoing}
            onClick={() => void add.undo()}
          >
            Undo
          </button>
        </div>
      )}
      {outcome?.type === 'undone' && <p role="status">Undone</p>}
      {add.undoError !== null && (
        <p className="field-error" role="alert">
          {add.undoError}
        </p>
      )}
    </>
  );
}
