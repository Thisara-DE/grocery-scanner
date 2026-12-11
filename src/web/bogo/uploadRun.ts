// One reading under way: sends the pages to the server a few at a time and reports every
// happening as an event for the state machine in bogoUpload.ts. useBogoUpload.ts owns one of these
// for each upload and passes the person's choices on to it.
//
// Rules the sending keeps:
//  - At most 3 pages are out at once, and a page is never sent twice at the same time (the server
//    counts tries per call, so two calls for one page could slip past the limit of 3).
//  - A page is drawn only when its turn comes, and its JPEG is kept for resends.

import type { ReadingSummary } from '../../server/bogo-readings';
import { ApiError, sendBogoPage } from '../api';
import type { ReadingProgress, UploadEvent } from './bogoUpload';
import type { PageSource } from './pageSources';

const PAGES_AT_ONCE = 3;
/** A send that did not get an answer is tried again after this long, up to 3 sends in all. */
const NETWORK_RETRY_MS = 2_000;
const NETWORK_ATTEMPTS = 3;
/** The server allows 3 tries and answers the next with page_tries_used. This stops a server that never does. */
const MAX_SENDS_PER_PAGE = 4;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One reading under way: the pages to send, what is out, and what the server has read so far. */
export class UploadRun {
  private readonly queue: number[];
  private readonly inFlight = new Set<number>();
  private readonly failed = new Set<number>();
  private halted = false;
  private live = true;
  /** The answer that knows the most pages read; answers can arrive out of order. */
  private latest: ReadingSummary;

  constructor(
    private readonly sources: PageSource[],
    first: ReadingSummary,
    private readonly emit: (event: UploadEvent) => void,
  ) {
    this.latest = first;
    this.queue = sources.map((_, index) => index + 1);
  }

  get readingId() {
    return this.latest.readingId;
  }
  get busy() {
    return this.inFlight.size > 0;
  }

  start() {
    this.pump();
  }

  /** Ends the run: nothing more is sent or reported, and the files are let go. */
  cancel() {
    this.live = false;
    this.sources.forEach((source) => source.release?.());
  }

  /** Carries on after a stop with the pages that are neither read, failed nor out. */
  resume() {
    if (!this.halted) return;
    this.halted = false;
    const read = new Set(this.latest.pagesRead);
    this.queue.length = 0;
    this.sources.forEach((_, index) => {
      const page = index + 1;
      if (!read.has(page) && !this.failed.has(page) && !this.inFlight.has(page))
        this.queue.push(page);
    });
    this.report({
      type: 'resumed',
      progress: {
        total: this.sources.length,
        done: read.size,
        itemCount: this.latest.itemCount,
        failed: [...this.failed].sort((a, b) => a - b),
      } satisfies ReadingProgress,
    });
    this.pump();
  }

  retry(page: number) {
    if (!this.failed.has(page) || this.inFlight.has(page) || this.halted) return;
    this.failed.delete(page);
    this.queue.push(page);
    this.report({ type: 'retry_started', page });
    this.pump();
  }

  drop(page: number) {
    this.failed.delete(page);
    this.report({ type: 'page_dropped', page });
  }

  private report(event: UploadEvent) {
    if (this.live) this.emit(event);
  }

  private halt(reason: 'claude_unavailable' | 'reading_gone' | 'network_error') {
    if (this.halted) return;
    this.halted = true;
    this.report({ type: 'stopped', reason });
  }

  private pump() {
    if (!this.live || this.halted) return;
    while (this.inFlight.size < PAGES_AT_ONCE) {
      const page = this.queue.shift();
      if (page === undefined) break;
      // Counted now, not when the send starts, so the next turn of this loop sees it.
      this.inFlight.add(page);
      void this.send(page);
    }
    if (this.inFlight.size === 0 && this.queue.length === 0) {
      this.report({ type: 'reading_finished', summary: this.latest });
    }
  }

  private fail(page: number) {
    this.failed.add(page);
    this.report({ type: 'page_failed', page });
  }

  private async send(page: number) {
    try {
      let jpeg: Blob;
      try {
        jpeg = await this.sources[page - 1]!.toJpeg();
      } catch {
        // A picture the browser cannot draw: nothing to send for it.
        this.fail(page);
        return;
      }

      let sends = 0;
      let networkFailures = 0;
      while (this.live && !this.halted) {
        sends += 1;
        try {
          const summary = await sendBogoPage(this.readingId, page, jpeg);
          this.failed.delete(page);
          if (summary.pagesRead.length >= this.latest.pagesRead.length) this.latest = summary;
          this.report({ type: 'page_read', summary: this.latest });
          return;
        } catch (error) {
          const code = error instanceof ApiError ? error.code : 'unexpected_response';
          if (code === 'page_failed' && sends < MAX_SENDS_PER_PAGE) continue;
          if (code === 'network_error') {
            networkFailures += 1;
            if (networkFailures >= NETWORK_ATTEMPTS) return this.halt('network_error');
            await wait(NETWORK_RETRY_MS);
            continue;
          }
          if (code === 'claude_unavailable' || code === 'reading_gone') return this.halt(code);
          // page_tries_used, or something this page cannot recover from.
          return this.fail(page);
        }
      }
    } finally {
      this.inFlight.delete(page);
      this.pump();
    }
  }
}
