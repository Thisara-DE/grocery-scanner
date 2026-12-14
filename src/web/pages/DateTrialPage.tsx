// A hidden screen for trying the on-phone date reader on real packages (no button leads here: the
// household opens /date-trial). Each read is listed with the text, how sure the reader was and what
// the date rules made of it, so what works and what does not can be reported. Nothing is saved or
// sent: no request is made, and the camera picture never leaves the phone.

import { useRef, useState } from 'react';
import { CameraReader } from '../components/CameraReader';
import { formatDate, kindLabel } from '../dates';
import type { Detector, loadDetector } from '../scan/detector';
import type { LabelReading } from '../scan/labelDate';
import { loadTextReader, type TextLine } from '../scan/textReader';

/** The list keeps this many of the newest reads. */
const MAX_ROWS = 20;

interface Row {
  id: number;
  lines: TextLine[];
  /** What the rules made of the text, as words. */
  outcome: string;
}

/** The phone's own today, as 'YYYY-MM-DD' (the trial needs no server, and so no pantry day). */
function localToday(): string {
  const now = new Date();
  const two = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** 'Best before · Jun 2027'; a text that can mean several dates lists them all. */
function describeReading(reading: LabelReading | null): string {
  if (reading === null) return 'No date';
  return reading.candidates
    .map(
      ({ kind, precision, normalizedDate }) =>
        `${kindLabel(kind)} · ${formatDate(normalizedDate, precision)}`,
    )
    .join(' or ');
}

// This screen reads no barcodes, so it gives the camera a reader that never sees one. The real one
// would download the barcode library on some phones, for nothing. Never reported, so the profile
// is only there to fit the type.
const noBarcodes: typeof loadDetector = () =>
  Promise.resolve<Detector>({ profile: 'camera_builtin', detect: () => Promise.resolve(null) });

interface Props {
  /** Replaces the text reader loader; tests pass a fake one. Keep it the same function between renders. */
  load?: typeof loadTextReader;
}

export function DateTrialPage({ load = loadTextReader }: Props) {
  const [today] = useState(localToday);
  const [rows, setRows] = useState<Row[]>([]);
  const [accepted, setAccepted] = useState<LabelReading | null>(null);
  const nextId = useRef(0);

  const addRow = (lines: TextLine[], reading: LabelReading | null) => {
    // A read that found no text at all says nothing, and would push the useful ones off the list.
    if (lines.length === 0) return;
    const row: Row = { id: nextId.current++, lines, outcome: describeReading(reading) };
    setRows((current) => [row, ...current].slice(0, MAX_ROWS));
  };

  return (
    <>
      <header className="page-header">
        <h1>Date reading trial</h1>
      </header>
      <p className="trial-note">Nothing here is saved.</p>

      <CameraReader
        onCode={() => {}}
        paused
        load={noBarcodes}
        dates={{ active: accepted === null, today, load, onReading: setAccepted, onLines: addRow }}
      />

      {accepted !== null && (
        <section className="trial-accepted" aria-label="Accepted reading" aria-live="polite">
          <p className="trial-accepted-date">{describeReading(accepted)}</p>
          {/* The text is data from a package: shown as text only. */}
          <p className="trial-accepted-text">{accepted.text}</p>
          <button type="button" onClick={() => setAccepted(null)}>
            Read again
          </button>
        </section>
      )}

      <ul className="trial-reads" aria-label="Reads">
        {rows.map((row) => (
          <li key={row.id} className="trial-read">
            {row.lines.map((line, index) => (
              <p key={index} className="trial-line">
                <span className="trial-text">{line.text}</span>
                <span className="trial-confidence">Confidence {Math.round(line.confidence)}</span>
              </p>
            ))}
            <p className="trial-outcome">{row.outcome}</p>
          </li>
        ))}
      </ul>
    </>
  );
}
