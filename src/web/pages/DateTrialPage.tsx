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
  /** How many reads in a row gave this same text. */
  count: number;
}

/** The text of a read, as one string: what tells two reads apart. Empty when nothing was read. */
function textOf(lines: TextLine[]): string {
  return lines.map((line) => line.text).join('\n');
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
  // Whole seconds from when reading started to the accepted reading; null until one is accepted.
  const [acceptedAfter, setAcceptedAfter] = useState<number | null>(null);
  const nextId = useRef(0);
  // When reading (re)started, on the monotonic clock: unlike the date, it never jumps.
  const [startedAt, setStartedAt] = useState(() => performance.now());

  const addRow = (lines: TextLine[], reading: LabelReading | null) => {
    // Reading goes on while the camera looks at the same thing, so a repeat only counts on the
    // newest row; otherwise the same text would push every other read off the list.
    setRows((current) => {
      const [newest, ...older] = current;
      if (newest !== undefined && textOf(newest.lines) === textOf(lines)) {
        return [{ ...newest, count: newest.count + 1 }, ...older];
      }
      const row: Row = { id: nextId.current++, lines, outcome: describeReading(reading), count: 1 };
      return [row, ...current].slice(0, MAX_ROWS);
    });
  };

  const accept = (reading: LabelReading) => {
    setAcceptedAfter(Math.round((performance.now() - startedAt) / 1000));
    setAccepted(reading);
  };

  const readAgain = () => {
    setStartedAt(performance.now());
    setAccepted(null);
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
        dates={{ active: accepted === null, today, load, onReading: accept, onLines: addRow }}
      />

      {accepted !== null && (
        <section className="trial-accepted" aria-label="Accepted reading" aria-live="polite">
          <p className="trial-accepted-date">{describeReading(accepted)}</p>
          <p className="trial-accepted-text">Accepted after {acceptedAfter} s</p>
          {/* The text is data from a package: shown as text only. */}
          <p className="trial-accepted-text">{accepted.text}</p>
          <button type="button" onClick={readAgain}>
            Read again
          </button>
        </section>
      )}

      <ul className="trial-reads" aria-label="Reads">
        {rows.map((row) => (
          <li key={row.id} className="trial-read">
            {row.lines.length === 0 && <p className="trial-text">No text</p>}
            {row.lines.map((line, index) => (
              <p key={index} className="trial-line">
                <span className="trial-text">{line.text}</span>
                <span className="trial-confidence">Confidence {Math.round(line.confidence)}</span>
              </p>
            ))}
            <p className="trial-outcome">
              {row.outcome}
              {row.count >= 2 && <span className="trial-confidence"> ×{row.count}</span>}
            </p>
          </li>
        ))}
      </ul>
    </>
  );
}
