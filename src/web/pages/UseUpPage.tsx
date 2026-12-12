// The Use up screen: point the camera at a finished package's barcode and one package comes off
// the pantry, with a card to say so and a way to undo it. The camera is the main way in; the typed
// field is there for a scanner, or when the camera cannot be used. The state behind it is in
// useUseUp.ts; this file only draws it.

import { useRef } from 'react';
import { Link, useSearchParams } from 'react-router';
import { BarcodeField } from '../components/BarcodeField';
import { CameraReader } from '../components/CameraReader';
import { messageFor } from '../messages';
import { usePantry } from '../usePantry';
import { useScannerFocus } from '../useScannerFocus';
import { useUseUp, type VisitEntry } from '../useUseUp';

interface CardProps {
  entry: VisitEntry;
  /** Only the latest card has the buttons that act on the visit as it stands. */
  isLast: boolean;
  busy: boolean;
  use: ReturnType<typeof useUseUp>;
}

function UseCard({ entry, isLast, busy, use }: CardProps) {
  return (
    <article className={`use-card use-card-${entry.kind}`}>
      <p className="use-card-title">{entry.title}</p>
      {entry.detail !== null && <p className="use-card-detail">{entry.detail}</p>}
      {entry.error !== null && (
        <p className="field-error" role="alert">
          {entry.error}
        </p>
      )}
      <div className="actions">
        {entry.canUndo && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void use.undo(entry.operationId)}
          >
            Undo
          </button>
        )}
        {isLast && entry.kind === 'took' && (
          <>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void use.throwAway()}
            >
              Threw it away instead
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void use.oneMore()}
            >
              +1 more
            </button>
          </>
        )}
        {entry.canRetry && (
          <button type="button" disabled={busy} onClick={() => void use.retry(entry.operationId)}>
            Retry
          </button>
        )}
        {entry.kind === 'none' && (
          <Link className="button secondary" to="/add">
            Add it instead
          </Link>
        )}
      </div>
    </article>
  );
}

export function UseUpPage() {
  const use = useUseUp();
  const { snapshot, status, errorCode, refresh } = usePantry();
  const barcodeRef = useRef<HTMLInputElement>(null);
  useScannerFocus(barcodeRef);
  // `/use?reader=library` skips the browser's own reader, to try the library on this phone.
  const [params] = useSearchParams();
  const { last, earlier, busy, turnedAway } = use;

  return (
    <>
      <header className="page-header">
        <h1>Use up</h1>
        <Link className="button secondary" to="/">
          Back to the pantry
        </Link>
      </header>

      {/* Nothing is read until the pantry is here: a code needs it to find its row. */}
      {snapshot === null &&
        (status === 'error' ? (
          <div className="banner" role="alert">
            <p>{messageFor(errorCode ?? '')}</p>
            <button type="button" onClick={() => void refresh()}>
              Retry
            </button>
          </div>
        ) : (
          <p role="status">Loading the pantry…</p>
        ))}

      <CameraReader
        onCode={(raw, profile) => void use.scan(raw, profile)}
        paused={busy || snapshot === null}
        forceLibrary={params.get('reader') === 'library'}
      />

      {/* While a post is out, a code shown to the camera is not read; this says why. A typed code
          waits its turn (one only), and a second one is turned away out loud, not dropped. */}
      {busy && <p role="status">Saving…</p>}
      {turnedAway && <p role="status">Still saving. Scan that one again.</p>}

      {/* A live region, so a screen reader says what the latest scan did. */}
      <div className="use-latest" aria-live="polite">
        {last !== null && <UseCard entry={last} isLast busy={busy} use={use} />}
      </div>

      <BarcodeField
        inputRef={barcodeRef}
        label="Type a barcode instead"
        autoFocus={false}
        onScan={(raw) => void use.scan(raw, 'keyboard')}
      />

      {earlier.length > 0 && (
        <section className="use-earlier">
          <h2>Earlier this visit</h2>
          {earlier.map((entry) => (
            <UseCard key={entry.operationId} entry={entry} isLast={false} busy={busy} use={use} />
          ))}
        </section>
      )}
    </>
  );
}
