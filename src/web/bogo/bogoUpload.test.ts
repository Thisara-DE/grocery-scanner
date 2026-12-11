import { describe, expect, it } from 'vitest';
import type { ReadingSummary } from '../../server/bogo-readings';
import {
  draftIsValid,
  uploadReducer,
  type SummaryState,
  type UploadEvent,
  type UploadState,
} from './bogoUpload';

function summaryOf(overrides: Partial<ReadingSummary> = {}): ReadingSummary {
  return {
    readingId: 'rd_1',
    pagesRead: [],
    itemCount: 0,
    validFrom: null,
    validTo: null,
    storeName: null,
    ...overrides,
  };
}

/** Feeds the events one after the other, from the state given. */
function run(start: UploadState, ...events: UploadEvent[]): UploadState {
  return events.reduce(uploadReducer, start);
}

const IDLE: UploadState = { step: 'idle' };

const dated = summaryOf({
  pagesRead: [1, 2, 3],
  itemCount: 34,
  validFrom: '2026-12-09',
  validTo: '2026-12-15',
  storeName: 'Coweta Crossroads',
});

describe('uploadReducer: the way through', () => {
  it('goes idle, preparing, reading, summary, saving and back to idle', () => {
    let state = run(IDLE, { type: 'chosen', notBought: 0 });
    expect(state).toEqual({ step: 'preparing' });

    state = run(state, { type: 'prepared', total: 3 });
    expect(state).toEqual({ step: 'reading', total: 3, done: 0, itemCount: 0, failed: [] });

    state = run(state, { type: 'page_read', summary: summaryOf({ pagesRead: [2], itemCount: 5 }) });
    expect(state).toEqual({ step: 'reading', total: 3, done: 1, itemCount: 5, failed: [] });

    state = run(state, { type: 'reading_finished', summary: dated });
    expect(state).toEqual({
      step: 'summary',
      total: 3,
      failed: [],
      summary: dated,
      draft: { storeName: 'Coweta Crossroads', validFrom: '2026-12-09', validTo: '2026-12-15' },
    });

    state = run(state, { type: 'save_started' });
    expect(state).toEqual({ step: 'saving' });

    expect(run(state, { type: 'saved' })).toEqual(IDLE);
  });

  it('asks before replacing when items are not bought, and Keep the current ad returns to idle', () => {
    const asking = run(IDLE, { type: 'chosen', notBought: 3 });
    expect(asking).toEqual({ step: 'confirm_replace', notBought: 3 });

    expect(run(asking, { type: 'cancelled' })).toEqual(IDLE);
    expect(run(asking, { type: 'replace_confirmed' })).toEqual({ step: 'preparing' });
  });

  it('lets Cancel drop the upload from any step', () => {
    const steps: UploadState[] = [
      { step: 'confirm_replace', notBought: 1 },
      { step: 'preparing' },
      { step: 'reading', total: 2, done: 1, itemCount: 3, failed: [] },
      { step: 'stopped', reason: 'network_error' },
      { step: 'summary', total: 1, failed: [], summary: dated, draft: draftFrom(dated) },
      { step: 'saving' },
      { step: 'refused', code: 'unsupported_file' },
    ];
    for (const step of steps) expect(run(step, { type: 'cancelled' })).toEqual(IDLE);
  });

  it('refuses files at once, before the question or any reading', () => {
    expect(run(IDLE, { type: 'refused', code: 'unsupported_file' })).toEqual({
      step: 'refused',
      code: 'unsupported_file',
    });
  });

  it('refuses a file before the reading starts', () => {
    const state = run({ step: 'preparing' }, { type: 'refused', code: 'unsupported_file' });
    expect(state).toEqual({ step: 'refused', code: 'unsupported_file' });
  });

  it('ignores an event that does not belong to the step', () => {
    // A late answer for a page, after Cancel, must not bring the upload back.
    expect(run(IDLE, { type: 'page_read', summary: dated })).toEqual(IDLE);
    expect(run(IDLE, { type: 'saved' })).toEqual(IDLE);
    expect(run({ step: 'saving' }, { type: 'page_failed', page: 2 })).toEqual({ step: 'saving' });
  });
});

describe('uploadReducer: pages that fail', () => {
  const reading: UploadState = { step: 'reading', total: 8, done: 0, itemCount: 0, failed: [] };

  it('lists a failed page, and Save without it drops it from the list', () => {
    let state = run(
      reading,
      { type: 'page_failed', page: 7 },
      { type: 'page_failed', page: 3 },
      { type: 'page_failed', page: 7 },
      { type: 'reading_finished', summary: summaryOf({ pagesRead: [1, 2, 4, 5, 6, 8] }) },
    );
    expect(state).toMatchObject({ step: 'summary', failed: [3, 7] });

    state = run(state, { type: 'page_dropped', page: 3 });
    expect(state).toMatchObject({ step: 'summary', failed: [7] });
    state = run(state, { type: 'page_dropped', page: 7 });
    expect(state).toMatchObject({ step: 'summary', failed: [] });
  });

  it('goes back to reading for a retried page, with its progress kept', () => {
    const summary: UploadState = {
      step: 'summary',
      total: 8,
      failed: [7],
      summary: summaryOf({ pagesRead: [1, 2, 3, 4, 5, 6, 8], itemCount: 40 }),
      draft: draftFrom(summaryOf()),
    };

    const retrying = run(summary, { type: 'retry_started', page: 7 });

    expect(retrying).toEqual({
      step: 'reading',
      total: 8,
      done: 7,
      itemCount: 40,
      failed: [],
      // What the person had typed travels with the retry.
      draft: draftFrom(summaryOf()),
    });
  });

  it('remembers a page that has no try left, through the retry and the summary', () => {
    let state = run(
      reading,
      { type: 'page_failed', page: 7 },
      { type: 'page_failed', page: 3, final: true },
      { type: 'reading_finished', summary: summaryOf({ pagesRead: [1, 2, 4, 5, 6, 8] }) },
    );
    expect(state).toMatchObject({ step: 'summary', failed: [3, 7], noRetry: [3] });

    // Retrying page 7 keeps the note about page 3, and page 7 fails for good this time.
    state = run(
      state,
      { type: 'retry_started', page: 7 },
      { type: 'page_failed', page: 7, final: true },
      { type: 'reading_finished', summary: summaryOf({ pagesRead: [1, 2, 4, 5, 6, 8] }) },
    );
    expect(state).toMatchObject({ failed: [3, 7], noRetry: [3, 7] });

    state = run(state, { type: 'page_dropped', page: 3 });
    expect(state).toMatchObject({ failed: [7], noRetry: [7] });
  });

  it('takes a page off the failed list once it is read', () => {
    const state = run(
      { ...reading, failed: [7] },
      { type: 'page_read', summary: summaryOf({ pagesRead: [7], itemCount: 2 }) },
    );
    expect(state).toMatchObject({ step: 'reading', done: 1, failed: [] });
  });
});

describe('uploadReducer: stops', () => {
  const reading: UploadState = { step: 'reading', total: 21, done: 6, itemCount: 12, failed: [] };

  it.each(['claude_unavailable', 'reading_gone', 'network_error'] as const)(
    'stops the upload on %s',
    (reason) => {
      expect(run(reading, { type: 'stopped', reason })).toEqual({ step: 'stopped', reason });
    },
  );

  it('resumes with the pages already read', () => {
    const progress = { total: 21, done: 6, itemCount: 12, failed: [4] };
    const stopped = run(reading, { type: 'stopped', reason: 'network_error' });

    expect(run(stopped, { type: 'resumed', progress })).toEqual({ step: 'reading', ...progress });
  });

  it('does not resume from any other step', () => {
    const progress = { total: 21, done: 6, itemCount: 12, failed: [] };
    expect(run(reading, { type: 'resumed', progress })).toEqual(reading);
  });

  it('stops when the save finds the reading gone, and returns to the summary on any other failure', () => {
    const summary: SummaryState = {
      step: 'summary',
      total: 3,
      failed: [],
      summary: dated,
      draft: draftFrom(dated),
    };
    const saving = run(summary, { type: 'save_started' });

    expect(run(saving, { type: 'stopped', reason: 'reading_gone' })).toEqual({
      step: 'stopped',
      reason: 'reading_gone',
    });
    expect(run(saving, { type: 'save_failed', code: 'network_error', back: summary })).toEqual({
      ...summary,
      problem: 'network_error',
    });
  });
});

describe('uploadReducer: the summary draft', () => {
  const finished = (summary: ReadingSummary) =>
    run(
      { step: 'reading', total: 1, done: 1, itemCount: summary.itemCount, failed: [] },
      { type: 'reading_finished', summary },
    );

  it("starts from the summary's dates and store", () => {
    expect(finished(dated)).toMatchObject({
      draft: { storeName: 'Coweta Crossroads', validFrom: '2026-12-09', validTo: '2026-12-15' },
    });
  });

  it('is empty when the pages showed none', () => {
    expect(finished(summaryOf({ pagesRead: [1], itemCount: 2 }))).toMatchObject({
      draft: { storeName: '', validFrom: '', validTo: '' },
    });
  });

  it('takes the changes the person types, and forgets an old save problem', () => {
    const edited = { storeName: 'Newnan', validFrom: '2026-12-10', validTo: '2026-12-16' };
    const state = run({ ...finished(dated), problem: 'invalid_dates' } as UploadState, {
      type: 'draft_changed',
      draft: edited,
    });
    expect(state).toMatchObject({ step: 'summary', draft: edited });
    expect(state).not.toHaveProperty('problem');
  });
});

describe('uploadReducer: the draft through a retry', () => {
  const typed = { storeName: 'Newnan', validFrom: '2026-12-10', validTo: '2026-12-16' };
  const summary = (draft: typeof typed): SummaryState => ({
    step: 'summary',
    total: 3,
    failed: [3],
    summary: summaryOf({ pagesRead: [1, 2], itemCount: 5 }),
    draft,
  });

  it('keeps the edits when the reading finishes again', () => {
    const state = run(
      summary(typed),
      { type: 'retry_started', page: 3 },
      { type: 'reading_finished', summary: dated },
    );
    expect(state).toMatchObject({ step: 'summary', draft: typed });
  });

  it('fills a field left empty from what the retried page showed', () => {
    const state = run(
      summary({ storeName: '', validFrom: '2026-12-10', validTo: '' }),
      { type: 'retry_started', page: 3 },
      { type: 'reading_finished', summary: dated },
    );
    expect(state).toMatchObject({
      draft: { storeName: 'Coweta Crossroads', validFrom: '2026-12-10', validTo: '2026-12-15' },
    });
  });

  it('keeps the edits through a stop and a resume', () => {
    const progress = { total: 3, done: 2, itemCount: 5, failed: [] };
    const state = run(
      summary(typed),
      { type: 'retry_started', page: 3 },
      { type: 'stopped', reason: 'network_error' },
      { type: 'resumed', progress },
      { type: 'reading_finished', summary: dated },
    );
    expect(state).toMatchObject({ step: 'summary', draft: typed });
  });
});

describe('draftIsValid', () => {
  const draft = { validFrom: '2026-12-09', validTo: '2026-12-15' };

  it('accepts real days with the end on or after the start', () => {
    expect(draftIsValid(draft)).toBe(true);
    expect(draftIsValid({ validFrom: '2026-12-09', validTo: '2026-12-09' })).toBe(true);
  });

  it('refuses an empty date', () => {
    expect(draftIsValid({ validFrom: '', validTo: '2026-12-15' })).toBe(false);
    expect(draftIsValid({ validFrom: '2026-12-09', validTo: '' })).toBe(false);
  });

  it('refuses an end before the start', () => {
    expect(draftIsValid({ validFrom: '2026-12-15', validTo: '2026-12-09' })).toBe(false);
  });

  it('refuses a day that is not on the calendar', () => {
    expect(draftIsValid({ validFrom: '2026-02-30', validTo: '2026-03-05' })).toBe(false);
  });
});

function draftFrom(summary: ReadingSummary) {
  return {
    storeName: summary.storeName ?? '',
    validFrom: summary.validFrom ?? '',
    validTo: summary.validTo ?? '',
  };
}
