// The live camera view that reads barcodes. It tells the page about a code through `onCode`, and
// only once the acceptance rule has seen it read steadily. The page owns the typed-barcode field,
// so the camera being refused or missing never blocks anyone: it just says so here.

import type { ScanProfile } from '../../domain/commands';
import { loadDetector } from '../scan/detector';
import { useCameraReader, type ReaderStatus } from '../scan/useCameraReader';

interface Props {
  /** Called once per package, with the text exactly as read and which reader read it. */
  onCode: (raw: string, profile: ScanProfile) => void;
  /** Nothing is read or reported while true (a card is being worked on). */
  paused?: boolean;
  /** Replaces the reader loader; tests pass a fake one. */
  load?: typeof loadDetector;
  /** Skips the browser's own reader, to try the library (`?reader=library`). */
  forceLibrary?: boolean;
}

const STATUS_TEXT: Record<ReaderStatus, string> = {
  starting: 'Starting the camera…',
  ready: 'Ready for the next barcode.',
  read: 'Read. Move it away, then show the next one.',
  idle_stopped: 'The camera stopped to save battery.',
  unavailable: 'The camera cannot be used here. You can type the barcode below.',
};

export function CameraReader({
  onCode,
  paused = false,
  load = loadDetector,
  forceLibrary = false,
}: Props) {
  const { videoRef, status, torch, start, toggleTorch } = useCameraReader({
    onCode,
    paused,
    load,
    forceLibrary,
  });
  const showsPicture = status !== 'idle_stopped' && status !== 'unavailable';

  return (
    <section className="camera-reader" aria-label="Camera">
      {/* Always in the page, so the camera has somewhere to play; hidden when there is no picture.
          Muted and inline: a phone would otherwise open it full screen. */}
      <video ref={videoRef} className="camera-video" hidden={!showsPicture} muted playsInline />
      <p role="status" className={`camera-status camera-status-${status}`}>
        {STATUS_TEXT[status]}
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
