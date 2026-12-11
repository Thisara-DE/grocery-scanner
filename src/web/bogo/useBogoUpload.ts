// Uploading a weekly ad: reads the files into pages, starts a reading on the server and hands the
// sending to an UploadRun (uploadRun.ts). Every happening goes to the state machine in
// bogoUpload.ts, which decides what the person sees.
//
// Nothing is saved until Save. Cancel drops everything here; the server forgets the unused
// reading by itself after 30 minutes.

import { useEffect, useReducer, useRef } from 'react';
import type { BogoState } from '../../server/bogo-routes';
import { ApiError, finishBogoReading, startBogoReading } from '../api';
import { draftIsValid, uploadReducer, type Draft, type UploadState } from './bogoUpload';
import { checkFiles, pageSourcesFrom, UploadInputError, type PageSource } from './pageSources';
import { UploadRun } from './uploadRun';

/** pdf.js is large: it is fetched only when a PDF is picked. */
const openPdf = (data: ArrayBuffer) => import('./pdfReader').then((module) => module.openPdf(data));

export interface BogoUploadControls {
  state: UploadState;
  choose(files: readonly File[]): void;
  confirmReplace(): void;
  cancel(): void;
  retryPage(page: number): void;
  resume(): void;
  saveWithout(page: number): void;
  setDraft(draft: Draft): void;
  save(): void;
}

export function useBogoUpload(options: {
  notBought: number;
  onSaved: (state: BogoState) => void;
}): BogoUploadControls {
  const [state, dispatch] = useReducer(uploadReducer, { step: 'idle' });
  const run = useRef<UploadRun | null>(null);
  const picked = useRef<readonly File[]>([]);
  // Counts every start and every cancel: work that finishes for an older count is dropped.
  const generation = useRef(0);

  function drop() {
    generation.current += 1;
    run.current?.cancel();
    run.current = null;
    picked.current = [];
  }

  // Leaving the tab drops the upload.
  useEffect(() => drop, []);

  /** Reads the files into pages and starts the reading on the server. */
  async function prepare(files: readonly File[]) {
    const mine = ++generation.current;
    let sources: PageSource[] = [];
    try {
      sources = await pageSourcesFrom(files, openPdf);
      // Cancel may have come while the files were being read: then no reading is started.
      if (generation.current !== mine) return sources.forEach((source) => source.release?.());
      const first = await startBogoReading();
      if (generation.current !== mine) return sources.forEach((source) => source.release?.());
      run.current = new UploadRun(sources, first, dispatch);
      dispatch({ type: 'prepared', total: sources.length });
      run.current.start();
    } catch (error) {
      sources.forEach((source) => source.release?.());
      if (generation.current !== mine) return;
      const known = error instanceof UploadInputError || error instanceof ApiError;
      dispatch({ type: 'refused', code: known ? error.code : 'unexpected_response' });
    }
  }

  function save() {
    const current = run.current;
    if (state.step !== 'summary' || current === null || current.busy) return;
    if (state.summary.itemCount === 0 || !draftIsValid(state.draft)) return;

    const back = state;
    dispatch({ type: 'save_started' });
    finishBogoReading(current.readingId, state.draft).then(
      (saved) => {
        if (run.current !== current) return;
        drop();
        dispatch({ type: 'saved' });
        options.onSaved(saved);
      },
      (error: unknown) => {
        if (run.current !== current) return;
        const code = error instanceof ApiError ? error.code : 'unexpected_response';
        dispatch(
          code === 'reading_gone'
            ? { type: 'stopped', reason: 'reading_gone' }
            : { type: 'save_failed', code, back },
        );
      },
    );
  }

  return {
    state,
    choose(files) {
      if (state.step !== 'idle' || files.length === 0) return;
      // A file that is not an ad is refused now, before the person is asked about replacing one.
      try {
        checkFiles(files);
      } catch (error) {
        if (error instanceof UploadInputError) dispatch({ type: 'refused', code: error.code });
        return;
      }
      picked.current = files;
      dispatch({ type: 'chosen', notBought: options.notBought });
      // With nothing to lose the upload starts at once; otherwise it waits for Replace.
      if (options.notBought === 0) void prepare(files);
    },
    confirmReplace() {
      if (state.step !== 'confirm_replace') return;
      dispatch({ type: 'replace_confirmed' });
      void prepare(picked.current);
    },
    cancel() {
      drop();
      dispatch({ type: 'cancelled' });
    },
    retryPage(page) {
      if (state.step === 'summary') run.current?.retry(page);
    },
    resume() {
      // A lost reading has nothing to carry on with: the person starts again.
      if (state.step === 'stopped' && state.reason !== 'reading_gone') run.current?.resume();
    },
    saveWithout(page) {
      if (state.step === 'summary') run.current?.drop(page);
    },
    setDraft(draft) {
      dispatch({ type: 'draft_changed', draft });
    },
    save,
  };
}
