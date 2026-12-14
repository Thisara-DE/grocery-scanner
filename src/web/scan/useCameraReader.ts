// Opens the rear camera and turns what it sees into reported barcodes. The camera and the reader
// are outside React, so this hook is where they are started, watched and (always) stopped again.
// What counts as one real scan is decided by acceptFrame (acceptReads.ts); this file only feeds it.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ScanProfile } from '../../domain/commands';
import { acceptFrame, GONE_MS, START, type AcceptState } from './acceptReads';
import { loadDetector, type Detector } from './detector';

/** A camera left on drains the battery, so it stops when nothing was read for this long (ms). */
export const IDLE_STOP_MS = 60_000;

/**
 * One frame the reader cannot handle is normal (the video has no picture yet, say) and counts as an
 * empty frame. This many in a row (about a second) means the reader itself is broken, and the
 * camera would only look like it works while never reading anything.
 */
export const MAX_FAILED_FRAMES = 30;

const REQUEST: MediaStreamConstraints = {
  audio: false,
  video: {
    facingMode: { ideal: 'environment' },
    width: { ideal: 1920 },
    height: { ideal: 1080 },
  },
};

export type ReaderStatus =
  | 'starting'
  | 'ready'
  /** A code was just reported and is still in view (or only just left it). */
  | 'read'
  | 'idle_stopped'
  | 'unavailable';

export interface CameraReaderOptions {
  onCode: (raw: string, profile: ScanProfile) => void;
  /** While true nothing is read and nothing is reported; the camera stays on. */
  paused: boolean;
  load: typeof loadDetector;
  forceLibrary: boolean;
}

/** `torch` is in the browsers' camera API but not yet in TypeScript's description of it. */
type TorchCapabilities = MediaTrackCapabilities & { torch?: boolean };
type TorchConstraints = MediaTrackConstraints & {
  advanced: (MediaTrackConstraintSet & { torch: boolean })[];
};

export function useCameraReader({ onCode, paused, load, forceLibrary }: CameraReaderOptions) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState<ReaderStatus>('starting');
  const [torch, setTorch] = useState({ available: false, on: false });
  // Changing it starts the camera again ("Start camera" after the idle stop).
  const [attempt, setAttempt] = useState(0);

  // The frame loop reads these on every frame. They are refs so a new `onCode` (a new render of the
  // page) or a change of `paused` never restarts the camera.
  const onCodeRef = useRef(onCode);
  const pausedRef = useRef(paused);
  const statusRef = useRef<ReaderStatus>('starting');
  const trackRef = useRef<MediaStreamTrack | null>(null);
  // Stops the running camera as the idle check does. Set by the effect below, which owns the camera.
  const idleStopRef = useRef<(() => void) | null>(null);
  // What the acceptance rule remembers. It outlives pauses and restarts of the camera, because a
  // package still in view must not be reported again just because the camera was off for a while.
  const acceptRef = useRef<AcceptState>(START);
  // The last time (ms) something happened: the camera opened, was un-paused, or a code was read.
  const activityAtRef = useRef(0);

  const show = useCallback((next: ReaderStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  // A layout effect so the loop sees a change of `paused` before its next frame.
  useLayoutEffect(() => {
    onCodeRef.current = onCode;
    pausedRef.current = paused;
  });

  // After any pause the empty gap is counted from now, never from before the pause: the time spent
  // paused says nothing about whether the package left the view. The reported codes stay blocked.
  const restartClocks = useCallback(() => {
    const now = performance.now();
    acceptRef.current = { ...acceptRef.current, lastSeenAt: now };
    activityAtRef.current = now;
  }, []);

  useLayoutEffect(() => {
    if (!paused) restartClocks();
  }, [paused, restartClocks]);

  useEffect(() => {
    // This run of the effect is over (unmounted, or restarted by "Start camera").
    let closed = false;
    // Whether the camera should be on. False once it stopped itself or could not start, so that
    // showing the page again does not switch it back on.
    let wanted = true;
    // Each opening of the camera gets a number; an older one that finishes late must give up.
    let generation = 0;
    let stream: MediaStream | null = null;
    let frame = 0;

    // Chrome and Safari both leave the camera running behind a hidden page unless it is stopped.
    const stopCamera = () => {
      generation += 1;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      stream = null;
      trackRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
      setTorch({ available: false, on: false });
    };

    const fail = (next: 'idle_stopped' | 'unavailable') => {
      wanted = false;
      stopCamera();
      show(next);
    };

    const watch = (detector: Detector, video: HTMLVideoElement, isStale: () => boolean) => {
      let failedFrames = 0;
      const tick = async () => {
        if (!pausedRef.current) {
          if (performance.now() - activityAtRef.current >= IDLE_STOP_MS)
            return fail('idle_stopped');

          let value: string | null = null;
          try {
            value = await detector.detect(video);
            failedFrames = 0;
          } catch {
            // Counted as an empty frame; the next one may be fine. See MAX_FAILED_FRAMES.
            failedFrames += 1;
          }
          if (isStale()) return;
          if (failedFrames >= MAX_FAILED_FRAMES) return fail('unavailable');

          // A pause that began while this frame was being read also discards it.
          if (!pausedRef.current) {
            const at = performance.now();
            const result = acceptFrame(acceptRef.current, value, at);
            acceptRef.current = result.state;
            if (result.accepted !== null) {
              activityAtRef.current = at;
              show('read');
              navigator.vibrate?.(80);
            } else if (statusRef.current === 'read' && at - result.state.lastSeenAt >= GONE_MS) {
              show('ready');
            }
            // Scheduled before the page is told, so a page that throws cannot end the loop.
            frame = requestAnimationFrame(tick);
            if (result.accepted !== null) onCodeRef.current(result.accepted, detector.profile);
            return;
          }
        }
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    };

    // The reader starts loading at once (it can be a large download) and is reused when the camera
    // is hidden and shown again; Start camera runs this setup again and loads it afresh. The empty
    // catch only stops an unhandled-rejection warning; open() handles it.
    const detectorReady = load({ forceLibrary });
    detectorReady.catch(() => {});

    const open = async () => {
      generation += 1;
      const mine = generation;
      const isStale = () => closed || mine !== generation;
      try {
        // A device (or a page that is not on https) with no camera API takes the same road as a
        // refused camera.
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('No camera API');
        const opened = await navigator.mediaDevices.getUserMedia(REQUEST);
        if (isStale()) {
          opened.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = opened;
        const detector = await detectorReady;
        if (isStale()) return; // stopCamera() has already stopped the stream.

        const video = videoRef.current;
        if (video === null) throw new Error('No video element');
        video.srcObject = opened;
        await video.play();
        if (isStale()) return;

        const track = opened.getVideoTracks()[0] ?? null;
        trackRef.current = track;
        const capabilities = track?.getCapabilities?.() as TorchCapabilities | undefined;
        setTorch({ available: capabilities?.torch === true, on: false });

        restartClocks();
        // Still "read" if a code from before the camera went off may still be in view.
        show(acceptRef.current.blocked.length > 0 ? 'read' : 'ready');
        watch(detector, video, isStale);
      } catch {
        // Refused, no camera, camera in use by another app, or the reader could not be loaded.
        if (!isStale()) fail('unavailable');
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stopCamera();
      } else if (wanted && stream === null) {
        show('starting');
        void open();
      }
    };

    idleStopRef.current = () => {
      if (!closed) fail('idle_stopped');
    };

    void open();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      closed = true;
      idleStopRef.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
      stopCamera();
    };
  }, [load, forceLibrary, attempt, show, restartClocks]);

  const start = useCallback(() => {
    show('starting');
    setAttempt((count) => count + 1);
  }, [show]);

  // For a page that reads something else off the same camera (a date) and finds it idle: the same
  // stop as this hook's own 60-second check.
  const idleStop = useCallback(() => idleStopRef.current?.(), []);

  const toggleTorch = useCallback(async () => {
    const next = !torch.on;
    try {
      const constraints: TorchConstraints = { advanced: [{ torch: next }] };
      await trackRef.current?.applyConstraints(constraints);
      setTorch((current) => ({ ...current, on: next }));
    } catch {
      // The camera refused; the light stays as it was.
    }
  }, [torch.on]);

  return { videoRef, status, torch, start, idleStop, toggleTorch };
}
