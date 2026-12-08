import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { draftFromBarcodeDate, type DateDraft } from '../dateDraft';
import { DateFields } from './DateFields';

/** Holds the rows the way the page does, and reports every change so a test can read it. */
function Harness({
  initial = [],
  errors,
  onRows,
}: {
  initial?: DateDraft[];
  errors?: Record<number, string>;
  onRows?: (rows: DateDraft[]) => void;
}) {
  const [rows, setRows] = useState(initial);
  return (
    <DateFields
      rows={rows}
      errors={errors}
      onChange={(next) => {
        setRows(next);
        onRows?.(next);
      }}
    />
  );
}

const barcodeDate = draftFromBarcodeDate({
  date_kind: 'use_by_or_expiry',
  raw_encoded_value: '270600',
  normalized_date: '2027-06',
  precision: 'month',
});

function lastRows(spy: ReturnType<typeof vi.fn<(rows: DateDraft[]) => void>>): DateDraft[] {
  const call = spy.mock.calls.at(-1);
  if (call === undefined) throw new Error('onChange was not called');
  return call[0];
}

describe('DateFields', () => {
  it('emits 2027-06 for month precision with year 2027 and month 6', async () => {
    const user = userEvent.setup();
    const spy = vi.fn<(rows: DateDraft[]) => void>();
    render(<Harness onRows={spy} />);

    await user.click(screen.getByRole('button', { name: 'Add a date' }));
    const row = screen.getByRole('group', { name: 'Date 1' });
    await user.selectOptions(within(row).getByLabelText('Precision'), 'month');
    await user.type(within(row).getByLabelText('Year'), '2027');
    await user.type(within(row).getByLabelText('Month'), '6');

    expect(lastRows(spy)[0]).toMatchObject({
      precision: 'month',
      normalizedDate: '2027-06',
      sourceType: 'manual_label',
    });
    expect(within(row).queryByLabelText('Day')).not.toBeInTheDocument();
    expect(within(row).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('rejects month 13 with a message', async () => {
    const user = userEvent.setup();
    const spy = vi.fn<(rows: DateDraft[]) => void>();
    render(<Harness onRows={spy} />);

    await user.click(screen.getByRole('button', { name: 'Add a date' }));
    const row = screen.getByRole('group', { name: 'Date 1' });
    await user.selectOptions(within(row).getByLabelText('Precision'), 'month');
    await user.type(within(row).getByLabelText('Year'), '2027');
    await user.type(within(row).getByLabelText('Month'), '13');

    expect(within(row).getByRole('alert')).toHaveTextContent(
      'That date does not exist on the calendar',
    );
    expect(lastRows(spy)[0]?.normalizedDate).toBe('2027-13');
  });

  it('does not nag about a date that is still being typed', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Add a date' }));
    await user.type(screen.getByLabelText('Year'), '20');

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('asks for the day only at day precision, and for the year only at year precision', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Add a date' }));
    const precision = screen.getByLabelText('Precision');

    expect(screen.getByLabelText('Day')).toBeInTheDocument();
    await user.selectOptions(precision, 'year');
    expect(screen.queryByLabelText('Month')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Day')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Year'), '2028');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('never offers use by / expiry for a date typed in by hand', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Add a date' }));

    const kind = within(screen.getByRole('group', { name: 'Date 1' })).getByLabelText('Kind');

    expect(within(kind).queryByRole('option', { name: 'Use by / expiry' })).not.toBeInTheDocument();
    expect(within(kind).getByRole('option', { name: 'Best before' })).toBeInTheDocument();
  });

  it('shows a date read from a barcode as text that cannot be edited, only removed', async () => {
    const spy = vi.fn<(rows: DateDraft[]) => void>();
    render(<Harness initial={[barcodeDate]} onRows={spy} />);
    const row = screen.getByRole('group', { name: 'Date 1' });

    expect(within(row).getByText('Use by / expiry Jun 2027')).toBeInTheDocument();
    expect(within(row).getByText('Read from the barcode')).toBeInTheDocument();
    expect(within(row).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(row).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Remove date 1' })).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });

  it('lets a corrected date be added by hand next to a removed barcode date', async () => {
    const user = userEvent.setup();
    const spy = vi.fn<(rows: DateDraft[]) => void>();
    render(<Harness initial={[barcodeDate]} onRows={spy} />);

    await user.click(screen.getByRole('button', { name: 'Remove date 1' }));
    await user.click(screen.getByRole('button', { name: 'Add a date' }));
    const row = screen.getByRole('group', { name: 'Date 1' });
    await user.selectOptions(within(row).getByLabelText('Precision'), 'month');
    await user.type(within(row).getByLabelText('Year'), '2027');
    await user.type(within(row).getByLabelText('Month'), '07');

    expect(lastRows(spy)).toHaveLength(1);
    expect(lastRows(spy)[0]).toMatchObject({
      normalizedDate: '2027-07',
      sourceType: 'manual_label',
    });
    expect(lastRows(spy)[0]).not.toHaveProperty('rawEncodedValue');
  });

  it('removes a row', async () => {
    const user = userEvent.setup();
    const spy = vi.fn<(rows: DateDraft[]) => void>();
    render(<Harness initial={[barcodeDate]} onRows={spy} />);

    await user.click(screen.getByRole('button', { name: 'Remove date 1' }));

    expect(lastRows(spy)).toEqual([]);
    expect(screen.queryByRole('group', { name: 'Date 1' })).not.toBeInTheDocument();
  });

  it('shows a message handed down for a row', () => {
    render(<Harness initial={[barcodeDate]} errors={{ 0: 'Choose year, month or day' }} />);

    expect(screen.getByRole('alert')).toHaveTextContent('Choose year, month or day');
  });

  it('keeps only digits in the number fields', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Add a date' }));

    await user.type(screen.getByLabelText('Year'), '2a0b27');

    expect(screen.getByLabelText('Year')).toHaveValue('2027');
  });
});
