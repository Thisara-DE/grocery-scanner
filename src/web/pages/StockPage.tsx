// The page for one stock group (/stock/:stockId): everything recorded about it, and the actions
// that change it. Like every page it reads the pantry snapshot from usePantry(); the actions and
// their save rules live in useStockActions.ts.

import { useId, useMemo, useRef, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { knownCategories } from '../../domain/categories';
import { DATE_KIND_VALUES, DATE_PRECISION_VALUES } from '../../domain/gs1';
import type { DateRecord, MovementRecord, StockRecord } from '../../domain/records';
import type { PantrySnapshot } from '../../server/service';
import { BarcodeField } from '../components/BarcodeField';
import { TextField } from '../components/TextField';
import { TypePicker } from '../components/TypePicker';
import { describeDate, LOCALE } from '../dates';
import { messageFor } from '../messages';
import { usePantry } from '../usePantry';
import { useScannerFocus } from '../useScannerFocus';
import { useStockActions, type ActionName, type UseReason } from '../useStockActions';
import { visibleText } from '../visibleText';

const REASONS: { value: UseReason; label: string }[] = [
  { value: 'used', label: 'Used' },
  { value: 'discarded', label: 'Discarded' },
  { value: 'donated', label: 'Donated' },
];

// --- Words for what was recorded -------------------------------------------------------------

/** "Best before 30 Jun 2027". A kind or precision this page does not know is shown as recorded. */
function describeRecordedDate(date: DateRecord): string {
  // find() returns the matching list entry, which already has the narrow type.
  const kind = DATE_KIND_VALUES.find((value) => value === date.date_kind);
  const precision = DATE_PRECISION_VALUES.find((value) => value === date.precision);
  if (kind === undefined || precision === undefined) {
    return `${date.date_kind} ${date.normalized_date}`.trim();
  }
  return describeDate(kind, date.normalized_date, precision);
}

function describeSource(sourceType: string): string {
  switch (sourceType) {
    case 'barcode':
      return 'Read from the barcode';
    case 'manual_label':
      return 'Typed from the label';
    default:
      return sourceType;
  }
}

/** "8 Dec 2026, 14:05" in the device's own time zone. */
function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(LOCALE, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    // h23 keeps midnight as 00 (some locales write 24).
    hourCycle: 'h23',
  }).format(date);
}

function describeMovement(movement: MovementRecord): string {
  const delta = movement.quantity_delta ?? 0;
  const amount = Math.abs(delta);
  switch (movement.action) {
    case 'add_purchase':
      return `Added ${amount} (purchase)`;
    case 'add_initial_count':
      return `Added ${amount} (pantry count)`;
    case 'use':
      return `Used ${amount}`;
    case 'discard':
      return `Discarded ${amount}`;
    case 'donate':
      return `Donated ${amount}`;
    case 'recount':
      if (delta > 0) return `Recounted: ${amount} added`;
      return delta < 0 ? `Recounted: ${amount} removed` : 'Recounted: no change';
    case 'undo':
      return 'Undone';
  }
}

/** Newest first. The movement id only settles movements recorded at the same moment. */
function newestFirst(movements: MovementRecord[]): MovementRecord[] {
  return [...movements].sort((a, b) => {
    if (a.occurred_at !== b.occurred_at) return a.occurred_at < b.occurred_at ? 1 : -1;
    if (a.movement_id === b.movement_id) return 0;
    return a.movement_id < b.movement_id ? 1 : -1;
  });
}

// --- Small pieces ----------------------------------------------------------------------------

function BackLink() {
  return (
    <Link className="button secondary" to="/">
      Back to the pantry
    </Link>
  );
}

/** A titled part of the page, so a screen reader can jump to it by name. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <section className="stock-section" aria-labelledby={headingId}>
      <h2 id={headingId}>{title}</h2>
      {children}
    </section>
  );
}

/** The message of a failed send, shown only in the part of the page the action belongs to. */
function Failure({
  failure,
  action,
}: {
  failure: { action: ActionName; message: string } | null;
  action: ActionName;
}) {
  if (failure?.action !== action) return null;
  return (
    <p className="field-error" role="alert">
      {failure.message}
    </p>
  );
}

function HistoryEntry({
  movement,
  canUndo,
  busy,
  onUndo,
}: {
  movement: MovementRecord;
  canUndo: boolean;
  busy: boolean;
  onUndo: () => void;
}) {
  const descriptionId = useId();
  return (
    <li>
      <time dateTime={movement.occurred_at}>{formatDateTime(movement.occurred_at)}</time>{' '}
      <span id={descriptionId}>{describeMovement(movement)}</span>
      {canUndo && (
        <button
          type="button"
          className="secondary"
          aria-describedby={descriptionId}
          disabled={busy}
          onClick={onUndo}
        >
          Undo
        </button>
      )}
    </li>
  );
}

// --- The page --------------------------------------------------------------------------------

function StockDetail({ stock, snapshot }: { stock: StockRecord; snapshot: PantrySnapshot }) {
  const count = stock.package_count ?? 0;
  const actions = useStockActions(stock.stock_id, count);
  const attachRef = useRef<HTMLInputElement>(null);
  // A scanner's Enter must never press another button on this page: it belongs to the attach field.
  useScannerFocus(attachRef);

  const product = snapshot.products.find((row) => row.product_id === stock.product_id);
  const productName = product?.name ?? 'Unknown product';

  const dates = snapshot.dates.filter((date) => date.stock_id === stock.stock_id);
  const scans = snapshot.scans.filter((scan) => scan.stock_id === stock.stock_id);
  const history = useMemo(
    () => newestFirst(snapshot.movements.filter((move) => move.stock_id === stock.stock_id)),
    [snapshot.movements, stock.stock_id],
  );
  // A movement already reversed by an undo cannot be undone again.
  const undone = useMemo(
    () => new Set(snapshot.movements.map((move) => move.reverses_movement_id)),
    [snapshot.movements],
  );

  return (
    <>
      <header className="page-header">
        <h1>{productName}</h1>
        <BackLink />
      </header>

      <p className="stock-quantity">{count > 0 ? `Quantity ${count}` : 'None left'}</p>
      <dl className="facts">
        <dt>Location</dt>
        <dd>{stock.location}</dd>
        <dt>Lot</dt>
        <dd>{stock.manufacturer_lot !== '' ? stock.manufacturer_lot : 'Not recorded'}</dd>
      </dl>

      {/* A polite live region, always on the page, so a screen reader announces what changes in it. */}
      <p role="status" className="confirmation">
        {actions.confirmation}
      </p>

      <Section title="Use or remove">
        <TextField
          label="Quantity"
          type="number"
          inputMode="numeric"
          min="1"
          max={count}
          step="1"
          value={actions.quantity}
          disabled={count === 0}
          error={actions.quantityError}
          onChange={(event) => actions.setQuantity(event.target.value)}
        />
        <fieldset>
          <legend>Reason</legend>
          {REASONS.map(({ value, label }) => (
            <label key={value} className="choice">
              <input
                type="radio"
                name="reason"
                value={value}
                checked={actions.reason === value}
                onChange={() => actions.setReason(value)}
              />
              {label}
            </label>
          ))}
        </fieldset>
        <Failure failure={actions.failure} action="use" />
        <button
          type="button"
          disabled={actions.saving || count === 0}
          onClick={() => void actions.use()}
        >
          Use / remove
        </button>
      </Section>

      <Section title="Recount">
        <TextField
          label="Counted quantity"
          type="number"
          inputMode="numeric"
          min="0"
          max="999"
          step="1"
          value={actions.counted}
          error={actions.countedError}
          onChange={(event) => actions.setCounted(event.target.value)}
        />
        <Failure failure={actions.failure} action="recount" />
        <button type="button" disabled={actions.saving} onClick={() => void actions.recount()}>
          Recount
        </button>
      </Section>

      {product !== undefined && (
        <Section title="Type">
          <TypePicker
            // A new key (the type changed) starts the picker again on the saved type.
            key={product.category}
            current={product.category}
            known={knownCategories(snapshot.products)}
            canSortAgain={snapshot.sorting.state !== 'off'}
            busy={actions.saving}
            error={actions.typeError}
            onSave={(category) => void actions.saveType(product.product_id, category)}
            onSortAgain={() => void actions.sortAgain(product.product_id)}
            onEdit={actions.clearTypeError}
          />
          <Failure failure={actions.failure} action="type" />
        </Section>
      )}

      <Section title="Attach barcode">
        <BarcodeField inputRef={attachRef} onScan={(raw) => void actions.attach(raw)} />
        <Failure failure={actions.failure} action="attach" />
      </Section>

      <Section title="Dates">
        {dates.length === 0 ? (
          <p>Date unknown</p>
        ) : (
          <ul>
            {dates.map((date) => (
              <li key={date.date_id}>
                {describeRecordedDate(date)}
                {date.source_type !== '' && <> · {describeSource(date.source_type)}</>}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Scans">
        {scans.length === 0 ? (
          <p>No barcodes scanned</p>
        ) : (
          <ul className="scans">
            {/* Plain text in <code>, never a link: a scanned address is data, not something to open. */}
            {scans.map((scan) => (
              <li key={scan.scan_id}>
                <code>{visibleText(scan.raw_received_text)}</code>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="History">
        <Failure failure={actions.failure} action="undo" />
        <ol className="history">
          {history.map((movement) => (
            <HistoryEntry
              key={movement.movement_id}
              movement={movement}
              canUndo={movement.action !== 'undo' && !undone.has(movement.movement_id)}
              busy={actions.saving}
              onUndo={() => void actions.undo(movement.operation_id)}
            />
          ))}
        </ol>
      </Section>
    </>
  );
}

export function StockPage() {
  const { stockId } = useParams();
  const { snapshot, status, errorCode, refresh } = usePantry();

  const banner = status === 'error' && (
    <div className="banner" role="alert">
      <p>{messageFor(errorCode ?? '')}</p>
      <button type="button" onClick={() => void refresh()}>
        Retry
      </button>
    </div>
  );

  // Nothing to show yet, and a failed load must not look like a missing entry.
  if (snapshot === null) {
    return (
      <>
        {banner}
        {status === 'loading' && <p role="status">Loading</p>}
        <BackLink />
      </>
    );
  }

  const stock = snapshot.stock.find((row) => row.stock_id === stockId);
  if (stock === undefined) {
    return (
      <>
        {banner}
        <h1>This stock entry was not found</h1>
        <BackLink />
      </>
    );
  }

  return (
    <>
      {banner}
      <StockDetail stock={stock} snapshot={snapshot} />
    </>
  );
}
