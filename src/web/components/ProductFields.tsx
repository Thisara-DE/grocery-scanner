// The product part of the form. A product the household already has is only named; a new one gets
// name, brand and size, pre-filled when the catalog suggested them.

import { NET_UNITS, type FieldErrors, type NetUnit, type ProductDraft } from '../addEntry';
import { TextField } from './TextField';

interface Props {
  product: ProductDraft;
  onChange: (product: ProductDraft) => void;
  errors: Pick<FieldErrors, 'name' | 'brand' | 'size'>;
}

const UNIT_LABELS: Record<NetUnit, string> = {
  g: 'g',
  kg: 'kg',
  oz: 'oz',
  lb: 'lb',
  ml: 'ml',
  l: 'l',
  fl_oz: 'fl oz',
  count: 'count',
};

export function ProductFields({ product, onChange, errors }: Props) {
  if (product.kind === 'household') {
    return (
      <section aria-label="Product">
        <p className="product-name">{product.name}</p>
        <p className="note">Already in your pantry list</p>
      </section>
    );
  }

  return (
    <section aria-label="Product">
      {product.notes.map((note) => (
        <p key={note} className="note">
          {note}
        </p>
      ))}
      <TextField
        label="Name"
        // A hand-entered item has no notes and nothing filled in, so start the cursor here.
        autoFocus={product.notes.length === 0}
        value={product.name}
        error={errors.name}
        onChange={(event) => onChange({ ...product, name: event.target.value })}
      />
      <TextField
        label="Brand"
        value={product.brand}
        error={errors.brand}
        onChange={(event) => onChange({ ...product, brand: event.target.value })}
      />
      <div className="field-pair">
        <TextField
          label="Size"
          type="number"
          inputMode="decimal"
          min="0"
          step="any"
          value={product.sizeNumber}
          error={errors.size}
          onChange={(event) => onChange({ ...product, sizeNumber: event.target.value })}
        />
        <div className="field">
          <label>
            Unit
            <select
              value={product.sizeUnit}
              onChange={(event) =>
                onChange({ ...product, sizeUnit: event.target.value as NetUnit })
              }
            >
              {NET_UNITS.map((unit) => (
                <option key={unit} value={unit}>
                  {UNIT_LABELS[unit]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
    </section>
  );
}
