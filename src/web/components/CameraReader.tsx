// The live camera view that reads barcodes, and, when a page asks for it, the date printed on a
// package. It tells the page about a code through `onCode`, and only once the acceptance rule has
// seen it read steadily. The page owns the typed-barcode field, so the camera being refused or
// missing never blocks anyone: it just says so here.

import { useEffect, useState } from 'react';
import type { ScanProfile } from '../../domain/commands';
import { loadDetector } from '../scan/detector';
import type { LabelReading } from '../scan/labelDate';
import {
  AIM_HEIGHT,
  AIM_WIDTH,
  aimOverlay,
  loadTextReader,
  type Box,
  type TextLine,
} from '../scan/textReader';
import { useCameraReader, type ReaderStatus } from '../scan/useCameraReader';
import { useDateReader, type DateReaderStatus } from '../scan/useDateReader';

interface Props {
  /** Called once per package, with the text exactly as read and which reader read it. */
  onCode: (raw: string, profile: ScanProfile) => void;
  /** Nothing is read or reported while true (a card is being worked on). */
  paused?: boolean;
  /** Replaces the reader loader; tests pass a fake one. */
  load?: typeof loadDetector;
  /** Skips the browser's own reader, to try the library (`?reader=library`). */
  forceLibrary?: boolean;
  /**
   * Also reads the printed date off the same camera picture. Without it nothing here changes.
   * The reader starts loading as soon as the camera is on, whether or not `active` is true yet.
   */
  dates?: {
    /** Dates are read only while true; the aiming box and the date words show only then. */
    active: boolean;
    /** The day the label's date is judged against, 'YYYY-MM-DD'. */
    today: string;
    /** Replaces the text reader loader; tests pass a fake one. Keep it the same function between renders. */
    load?: typeof loadTextReader;
    /** Called when the same date has been read twice in a row. */
    onReading: (reading: LabelReading) => void;
    /** Every read, for the trial screen: its lines and what the rules made of them. */
    onLines?: (lines: TextLine[], reading: LabelReading | null) => void;
  };
}

const STATUS_TEXT: Record<ReaderStatus, string> = {
  starting: 'Starting the camera…',
  ready: 'Ready for the next barcode.',
  read: 'Read. Move it away, then show the next one.',
  idle_stopped: 'The camera stopped to save battery.',
  unavailable: 'The camera cannot be used here. You can type the barcode below.',
};

// What the status line says while a date is being read. 'off' has no words: the camera's own come
// through (a camera still starting, stopped or refused).
const DATE_STATUS_TEXT: Record<Exclude<DateReaderStatus, 'off'>, string> = {
  loading: 'Getting the date reader ready…',
  reading: 'Now show the printed date.',
  slow: 'No date read yet. Try the light, move closer, or type it below.',
  unavailable: 'The date reader cannot be used here. You can type the date below.',
};

const IGNORE = () => {};

/** Until the picture's real size is known, the box is taken to be the same shape as the view. */
const DEFAULT_AIM: Box = {
  left: ((1 - AIM_WIDTH) / 2) * 100,
  top: ((1 - AIM_HEIGHT) / 2) * 100,
  width: AIM_WIDTH * 100,
  height: AIM_HEIGHT * 100,
};

export function CameraReader({
  onCode,
  paused = false,
  load = loadDetector,
  forceLibrary = false,
  dates,
}: Props) {
  const { videoRef, status, torch, start, idleStop, toggleTorch } = useCameraReader({
    onCode,
    paused,
    load,
    forceLibrary,
  });
  const showsPicture = status !== 'idle_stopped' && status !== 'unavailable';
  const readingDates = dates?.active === true;

  const dateStatus = useDateReader({
    videoRef,
    cameraLive: status === 'ready' || status === 'read',
    active: readingDates,
    today: dates?.today ?? '',
    load: dates === undefined ? null : (dates.load ?? loadTextReader),
    onReading: dates?.onReading ?? IGNORE,
    onLines: dates?.onLines,
    // A camera left on drains the battery. The barcode reader's own idle check stands aside while
    // a page is paused, so the date reader is the one that stops it.
    onIdle: idleStop,
  });

  // The camera's own words win while it is not running (starting, stopped, refused); a date
  // reader that is not reading has no words either.
  const cameraRunning = status === 'starting' || status === 'ready' || status === 'read';
  const dateWords = readingDates && cameraRunning && dateStatus !== 'off';
  const text = dateWords ? DATE_STATUS_TEXT[dateStatus] : STATUS_TEXT[status];
  const warn = dateWords ? dateStatus === 'unavailable' : status === 'unavailable';
  const statusClass = warn ? 'camera-status-unavailable' : `camera-status-${status}`;

  // The box is drawn over the part of the picture that is read. The video is `object-fit: cover`
  // (styles.css), so where that part falls depends on the picture's size and the view's, which are
  // measured when they are known and change.
  const showsAim = readingDates && showsPicture;
  const [aim, setAim] = useState<Box>(DEFAULT_AIM);
  useEffect(() => {
    const video = videoRef.current;
    if (!showsAim || video === null) return;
    const measure = () => {
      if (video.videoWidth === 0 || video.clientWidth === 0) return;
      setAim(
        aimOverlay(
          { width: video.videoWidth, height: video.videoHeight },
          { width: video.clientWidth, height: video.clientHeight },
        ),
      );
    };
    measure();
    video.addEventListener('loadedmetadata', measure);
    video.addEventListener('resize', measure);
    window.addEventListener('resize', measure);
    return () => {
      video.removeEventListener('loadedmetadata', measure);
      video.removeEventListener('resize', measure);
      window.removeEventListener('resize', measure);
    };
  }, [showsAim, videoRef]);

  return (
    <section className="camera-reader" aria-label="Camera">
      {/* Always in the page, so the camera has somewhere to play; hidden when there is no picture.
          Muted and inline: a phone would otherwise open it full screen. */}
      <div className="camera-frame" hidden={!showsPicture}>
        <video ref={videoRef} className="camera-video" muted playsInline />
        {showsAim && (
          <div
            className="camera-aim"
            data-testid="aim-box"
            style={{
              left: `${aim.left}%`,
              top: `${aim.top}%`,
              width: `${aim.width}%`,
              height: `${aim.height}%`,
            }}
          />
        )}
      </div>
      <p role="status" className={`camera-status ${statusClass}`}>
        {text}
      </p>
      <div className="camera-actions">
        {/* Also after "cannot be used": a swiped-away prompt, a camera another app held for a moment
            or a reader download that failed are all worth another try, and nothing else would
            bring the camera back short of reloading the page. */}
        {(status === 'idle_stopped' || status === 'unavailable') && (
          <button type="button" onClick={start}>
            Start camera
          </button>
        )}
        {torch.available && (
          <button
            type="button"
            className="secondary"
            aria-pressed={torch.on}
            onClick={() => void toggleTorch()}
          >
            Light
          </button>
        )}
      </div>
    </section>
  );
}
