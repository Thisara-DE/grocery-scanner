// The place and type filters above the stock table. On a wide screen each is a row of buttons
// (one tap to choose); on a phone each is a dropdown, because a dozen buttons would fill the screen.

import { useId } from 'react';
import { NOT_SORTED, categoryKey } from '../../domain/categories';
import type { StockTableFilter } from '../../domain/stock-table';
import { useIsNarrow } from '../useIsNarrow';

interface Props {
  places: string[];
  /** The types in the pantry; NOT_SORTED ('') is in the list while some product has no type. */
  types: string[];
  filter: StockTableFilter;
  onPlace(place: string | null): void;
  onType(type: string | null): void;
}

/** One filter row: "All ..." first, then one choice per value. `null` is the "all" choice. */
interface FilterProps {
  label: string; // 'Place' or 'Type'
  allLabel: string;
  values: string[];
  /** The words on the button for a value ('' is "Not sorted yet"). */
  nameOf(value: string): string;
  chosen: string | null;
  onChoose(value: string | null): void;
}

/** Same place or type, whatever the capitals or spaces. */
function sameChoice(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return categoryKey(a) === categoryKey(b);
}

function FilterButtons({ label, allLabel, values, nameOf, chosen, onChoose }: FilterProps) {
  return (
    <div className="filter-row" role="group" aria-label={label}>
      <button
        type="button"
        className="secondary"
        aria-pressed={chosen === null}
        onClick={() => onChoose(null)}
      >
        {allLabel}
      </button>
      {values.map((value) => (
        <button
          key={value}
          type="button"
          className="secondary"
          aria-pressed={sameChoice(chosen, value)}
          onClick={() => onChoose(value)}
        >
          {nameOf(value)}
        </button>
      ))}
    </div>
  );
}

function FilterSelect({ label, allLabel, values, nameOf, chosen, onChoose }: FilterProps) {
  const id = useId();
  // The option value is the position in `values`, so a type of '' (not sorted) cannot be
  // mistaken for "all", which is the empty option value.
  const selected = values.findIndex((value) => sameChoice(chosen, value));
  return (
    <div className="filter-select">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={selected === -1 ? '' : String(selected)}
        onChange={(event) => {
          const picked = event.target.value;
          onChoose(picked === '' ? null : (values[Number(picked)] ?? null));
        }}
      >
        <option value="">{allLabel}</option>
        {values.map((value, index) => (
          <option key={value} value={index}>
            {nameOf(value)}
          </option>
        ))}
      </select>
    </div>
  );
}

export function StockFilters({ places, types, filter, onPlace, onType }: Props) {
  const narrow = useIsNarrow();
  const place: FilterProps = {
    label: 'Place',
    allLabel: 'All places',
    values: places,
    nameOf: (value) => value,
    chosen: filter.place,
    onChoose: onPlace,
  };
  const type: FilterProps = {
    label: 'Type',
    allLabel: 'All types',
    values: types,
    nameOf: (value) => (value === NOT_SORTED ? 'Not sorted yet' : value),
    chosen: filter.type,
    onChoose: onType,
  };
  return (
    <div className="stock-filters">
      {narrow ? (
        <>
          <FilterSelect {...place} />
          <FilterSelect {...type} />
        </>
      ) : (
        <>
          <FilterButtons {...place} />
          <FilterButtons {...type} />
        </>
      )}
    </div>
  );
}
