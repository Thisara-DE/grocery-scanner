// The steps of uploading a weekly ad, as a pure state machine. useBogoUpload.ts does the work
// (reading files, sending pages) and reports what happened as events; this file decides what
// step that leaves the upload in. An event that does not belong to the current step is ignored,
// so a late answer from a page, after Cancel, cannot bring a dropped upload back.

import { isIsoDate } from '../../domain/bogo';
import type { ReadingSummary } from '../../server/bogo-readings';

export interface Draft {
  storeName: string;
  validFrom: string;
  validTo: string;
}

export type StopReason = 'claude_unavailable' | 'reading_gone' | 'network_error';

export type UploadState =
  | { step: 'idle' }
  | { step: 'confirm_replace'; notBought: number }
  | { step: 'preparing' }
  | {
      step: 'reading';
      total: number;
      done: number;
      itemCount: number;
      failed: number[];
      /** Failed pages with no try left at the server: no Try again for them. */
      noRetry?: number[];
      /** What the person typed in the summary before a page was tried again. */
      draft?: Draft;
    }
  | { step: 'stopped'; reason: StopReason; draft?: Draft }
  | {
      step: 'summary';
      total: number;
      failed: number[];
      noRetry?: number[];
      summary: ReadingSummary;
      draft: Draft;
      /** The code of the last Save that did not go through, shown with the summary. */
      problem?: string;
    }
  | { step: 'saving' }
  | { step: 'refused'; code: string };

export type SummaryState = Extract<UploadState, { step: 'summary' }>;

/** What the hook knows about a reading that was stopped, so that it can carry on. */
export interface ReadingProgress {
  total: number;
  done: number;
  itemCount: number;
  failed: number[];
  noRetry?: number[];
}

export type UploadEvent =
  /** Files were chosen. With items not bought yet the person is asked before anything is sent. */
  | { type: 'chosen'; notBought: number }
  | { type: 'replace_confirmed' }
  /** Cancel, or Keep the current ad, or closing a message: back to the start, nothing changed. */
  | { type: 'cancelled' }
  | { type: 'refused'; code: string }
  /** The pages are ready to be sent and the server has a reading for them. */
  | { type: 'prepared'; total: number }
  /** A page was read; the summary is the server's latest, with every page read so far. */
  | { type: 'page_read'; summary: ReadingSummary }
  /** `final`: the server will take no more tries for this page, so Try again is not offered. */
  | { type: 'page_failed'; page: number; final?: boolean }
  | { type: 'reading_finished'; summary: ReadingSummary }
  | { type: 'stopped'; reason: StopReason }
  | { type: 'resumed'; progress: ReadingProgress }
  | { type: 'retry_started'; page: number }
  /** Save without it: the person accepts the ad without this page. */
  | { type: 'page_dropped'; page: number }
  | { type: 'draft_changed'; draft: Draft }
  | { type: 'save_started' }
  | { type: 'saved' }
  /** The save did not go through; `back` is the summary the person pressed Save on. */
  | { type: 'save_failed'; code: string; back: SummaryState };

const IDLE: UploadState = { step: 'idle' };

const byNumber = (a: number, b: number) => a - b;

/** The `noRetry` field, left out while the list is empty. */
const draftField = (draft: Draft | undefined) => (draft ? { draft } : {});

/** What the person typed wins; a field they left empty is filled from the pages. */
function mergeDraft(typed: Draft | undefined, summary: ReadingSummary): Draft {
  const fromPages = draftFrom(summary);
  if (!typed) return fromPages;
  return {
    storeName: typed.storeName || fromPages.storeName,
    validFrom: typed.validFrom || fromPages.validFrom,
    validTo: typed.validTo || fromPages.validTo,
  };
}

const noRetryField = (pages: number[] | undefined) => (pages?.length ? { noRetry: pages } : {});

/** The store and the sale days the pages showed, or empty for the person to fill in. */
function draftFrom(summary: ReadingSummary): Draft {
  return {
    storeName: summary.storeName ?? '',
    validFrom: summary.validFrom ?? '',
    validTo: summary.validTo ?? '',
  };
}

export function uploadReducer(state: UploadState, event: UploadEvent): UploadState {
  if (event.type === 'cancelled') return IDLE;

  switch (state.step) {
    case 'idle':
      // Files that are not an ad are refused before the question about replacing the ad.
      if (event.type === 'refused') return { step: 'refused', code: event.code };
      if (event.type === 'chosen') {
        return event.notBought > 0
          ? { step: 'confirm_replace', notBought: event.notBought }
          : { step: 'preparing' };
      }
      return state;

    case 'confirm_replace':
      return event.type === 'replace_confirmed' ? { step: 'preparing' } : state;

    case 'preparing':
      if (event.type === 'prepared') {
        return { step: 'reading', total: event.total, done: 0, itemCount: 0, failed: [] };
      }
      if (event.type === 'refused') return { step: 'refused', code: event.code };
      return state;

    case 'reading':
      switch (event.type) {
        case 'page_read':
          return {
            ...state,
            done: event.summary.pagesRead.length,
            itemCount: event.summary.itemCount,
            failed: state.failed.filter((page) => !event.summary.pagesRead.includes(page)),
            ...noRetryField(
              state.noRetry?.filter((page) => !event.summary.pagesRead.includes(page)),
            ),
          };
        case 'page_failed': {
          const failed = state.failed.includes(event.page)
            ? state.failed
            : [...state.failed, event.page].sort(byNumber);
          const noRetry = event.final
            ? [...new Set([...(state.noRetry ?? []), event.page])].sort(byNumber)
            : state.noRetry;
          return { ...state, failed, ...noRetryField(noRetry) };
        }
        case 'reading_finished':
          return {
            step: 'summary',
            total: state.total,
            failed: state.failed,
            ...noRetryField(state.noRetry),
            summary: event.summary,
            draft: mergeDraft(state.draft, event.summary),
          };
        case 'stopped':
          return { step: 'stopped', reason: event.reason, ...draftField(state.draft) };
        default:
          return state;
      }

    case 'stopped':
      if (event.type === 'resumed') {
        return { step: 'reading', ...event.progress, ...draftField(state.draft) };
      }
      return state;

    case 'summary':
      switch (event.type) {
        case 'retry_started':
          return {
            step: 'reading',
            total: state.total,
            done: state.summary.pagesRead.length,
            itemCount: state.summary.itemCount,
            failed: state.failed.filter((page) => page !== event.page),
            ...noRetryField(state.noRetry),
            draft: state.draft,
          };
        case 'page_dropped': {
          const { noRetry, ...rest } = state;
          return {
            ...rest,
            failed: state.failed.filter((page) => page !== event.page),
            ...noRetryField(noRetry?.filter((page) => page !== event.page)),
          };
        }
        case 'draft_changed':
          // Built again without `problem`: a new edit is a new try, so the old complaint is gone.
          return {
            step: 'summary',
            total: state.total,
            failed: state.failed,
            ...noRetryField(state.noRetry),
            summary: state.summary,
            draft: event.draft,
          };
        case 'save_started':
          return { step: 'saving' };
        default:
          return state;
      }

    case 'saving':
      switch (event.type) {
        case 'saved':
          return IDLE;
        case 'stopped':
          return { step: 'stopped', reason: event.reason };
        case 'save_failed':
          return { ...event.back, problem: event.code };
        default:
          return state;
      }

    case 'refused':
      return state;
  }
}

/** True when the draft's dates are real and the end is on or after the start. */
export function draftIsValid(draft: { validFrom: string; validTo: string }): boolean {
  // ISO dates sort as text, so comparing the strings compares the days.
  return isIsoDate(draft.validFrom) && isIsoDate(draft.validTo) && draft.validTo >= draft.validFrom;
}
