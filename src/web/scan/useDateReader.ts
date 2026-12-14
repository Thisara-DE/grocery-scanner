// Feeds the camera's picture to the text reader and turns what it reads into label dates. The
// camera is owned by useCameraReader; this hook only looks at the same video element. What the
// text means is decided by readLabelDate (labelDate.ts) and when a reading counts by acceptDateRead
// (acceptDateReads.ts); this file only runs them in a loop. No picture and no text leaves here.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { acceptDateRead, DATE_START } from './acceptDateReads';
import { readLabelDate, type LabelReading } from './labelDate';
import type { loadTextReader, TextLine, TextReader } from './textReader';
import { IDLE_STOP_MS, MAX_FAILED_FRAMES } from './useCameraReader';

/** After this long (ms) reading with no date accepted, the screen may tell the person it is slow. */
export const SLOW_MS = 20_000;

/** Reading is slow work for a phone, so the next read starts no sooner than this (ms) after the last. */
export const READ_GAP_MS = 150;

export type DateReaderStatus = 'off' | 'loading' | 'reading' | 'slow' | 'unavailable';

export interface DateReaderOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  /** The camera hook's status is 'ready' or 'read'. */
  cameraLive: boolean;
  /** Reads only while true. */
  active: boolean;
  today: string;
  /** Null on a screen with no date reading (Use up): nothing is loaded and the status stays 'off'. Keep it the same function between renders. */
  load: typeof loadTextReader | null;
  onReading: (reading: LabelReading) => void;
  /** Every read, for the trial screen: its lines and what the rules made of them. */
  onLines?: (lines: TextLine[], reading: LabelReading | null) => void;
  /** Called after IDLE_STOP_MS of reading with nothing accepted. */
  onIdle: () => void;
}

export function useDateReader({
  videoRef,
  cameraLive,
  active,
  today,
  load,
  onReading,
  onLines,
  onIdle,
}: DateReaderOptions): DateReaderStatus {
  const [reader, setReader] = useState<TextReader | null>(null);
  // The reader could not be loaded, or fails on every frame.
  const [broken, setBroken] = useState(false);
  const [slow, setSlow] = useState(false);

  // The loop reads these on every read. They are refs so a new callback (a new render of the page)
  // never restarts reading.
  const todayRef = useRef(today);
  const onReadingRef = useRef(onReading);
  const onLinesRef = useRef(onLines);
  const onIdleRef = useRef(onIdle);
  useLayoutEffect(() => {
    todayRef.current = today;
    onReadingRef.current = onReading;
    onLinesRef.current = onLines;
    onIdleRef.current = onIdle;
  });

  // The reader starts loading at once (it is a large download), even while nothing is read yet, so
  // it is ready by the time the person aims at a label. It is closed when the screen goes.
  useEffect(() => {
    if (load === null) return;
    let closed = false;
    let loaded: TextReader | null = null;
    load().then(
      (next) => {
        if (closed) void next.close();
        else {
          loaded = next;
          setReader(next);
        }
      },
      () => {
        if (!closed) setBroken(true);
      },
    );
    return () => {
      closed = true;
      void loaded?.close();
    };
  }, [load]);

  const reading = reader !== null && !broken && active && cameraLive;

  useEffect(() => {
    if (!reading) return;
    // This run of reading is over (the screen went away, or `reading` turned false).
    let stale = false;
    let accept = DATE_START;
    let failedReads = 0;
    let readTimer: ReturnType<typeof setTimeout> | undefined;
    let slowTimer: ReturnType<typeof setTimeout> | undefined;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;

    // Both clocks count from the last accepted date, or from when reading started.
    const startClocks = () => {
      clearTimeout(slowTimer);
      clearTimeout(idleTimer);
      slowTimer = setTimeout(() => setSlow(true), SLOW_MS);
      idleTimer = setTimeout(() => onIdleRef.current(), IDLE_STOP_MS);
    };

    const readOnce = async () => {
      const video = videoRef.current;
      let lines: TextLine[] = [];
      try {
        if (video === null) throw new Error('No video element');
        lines = await reader.read(video);
        failedReads = 0;
      } catch {
        // Counted as an empty read; the next one may be fine. See MAX_FAILED_FRAMES.
        failedReads += 1;
      }
      if (stale) return;
      if (failedReads >= MAX_FAILED_FRAMES) return setBroken(true);

      // The text is data from a package: it is only passed on, never logged or shown as markup here.
      const found = readLabelDate(lines.map((line) => line.text).join('\n'), todayRef.current);
      const result = acceptDateRead(accept, found);
      accept = result.state;
      // Scheduled before the page is told, so a page that throws cannot end the loop.
      readTimer = setTimeout(() => void readOnce(), READ_GAP_MS);
      onLinesRef.current?.(lines, found);
      if (result.accepted !== null) {
        startClocks();
        setSlow(false);
        navigator.vibrate?.(80);
        onReadingRef.current(result.accepted);
      }
    };

    startClocks();
    void readOnce();
    return () => {
      stale = true;
      clearTimeout(readTimer);
      clearTimeout(slowTimer);
      clearTimeout(idleTimer);
      // Reading starts again with a clean slate, so "slow" is not carried over.
      setSlow(false);
    };
  }, [reading, reader, videoRef]);

  if (load === null) return 'off';
  if (broken) return 'unavailable';
  if (reader === null) return 'loading';
  if (!reading) return 'off';
  return slow ? 'slow' : 'reading';
}
