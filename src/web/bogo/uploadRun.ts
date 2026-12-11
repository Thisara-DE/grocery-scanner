// One reading under way: sends the pages to the server a few at a time and reports every
// happening as an event for the state machine in bogoUpload.ts. useBogoUpload.ts owns one of these
// for each upload and passes the person's choices on to it.
//
// Rules the sending keeps:
//  - At most 3 pages are out at once, and a page is never sent twice at the same time (the server
//    counts tries per call, so two calls for one page could slip past the limit of 3).
//  - A page is drawn only when its turn comes; its JPEG is kept only within one send (for its
//    resends), and drawn again if the page is sent again later.

import type { ReadingSummary } from '../../server/bogo-readings';
import { ApiError, sendBogoPage } from '../api';
import type { ReadingProgress, UploadEvent } from './bogoUpload';
import type { PageSource } from './pageSources';

const PAGES_AT_ONCE = 3;
/** A send that did not get an answer is tried again after this long, up to 3 sends in all. */
const NETWORK_RETRY_MS = 2_000;
const NETWORK_ATTEMPTS = 3;
/**
 * The server allows 3 tries a page. A page is sent on its own until it has failed twice (the first
 * send and one retry), which leaves the third try for the person's Try again.
 */
const AUTOMATIC_FAILURES = 2;
const MANUAL_FAILURES = 3;
/** A send that has had no answer after this long is given up, like a lost connection. */
const SEND_TIMEOUT_MS = 120_000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One reading under way: the pages to send, what is out, and what the server has read so far. */
export class UploadRun {
  private readonly queue: number[];
  private readonly inFlight = new Set<number>();
  private readonly failed = new Set<number>();
  /** Pages the person asked to try again: their send is the last one the server allows. */
  private readonly retried = new Set<number>();
  /** Failed pages with no try left. */
  private readonly spent = new Set<number>();
  /**
   * How many times the server answered page_failed for each page. Kept on the run, not on one
   * send, so a stop and a resume cannot start the count again and spend the person's last try.
   */
  private readonly pageFailures = new Map<number, number>();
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
        ...(this.spent.size > 0 && { noRetry: [...this.spent].sort((a, b) => a - b) }),
      } satisfies ReadingProgress,
    });
    this.pump();
  }

  retry(page: number) {
    if (!this.failed.has(page) || this.spent.has(page) || this.inFlight.has(page) || this.halted) {
      return;
    }
    this.failed.delete(page);
    this.retried.add(page);
    this.queue.push(page);
    this.report({ type: 'retry_started', page });
    this.pump();
  }

  drop(page: number) {
    this.failed.delete(page);
    this.spent.delete(page);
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

  /** `final`: the server will take no more tries, so Try again is not offered for the page. */
  private fail(page: number, final: boolean) {
    this.failed.add(page);
    if (final) this.spent.add(page);
    this.report({ type: 'page_failed', page, final });
  }

  /** One request for the page, given up after SEND_TIMEOUT_MS: it then fails as a network_error. */
  private async sendWithLimit(page: number, jpeg: Blob): Promise<ReadingSummary> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
    try {
      return await sendBogoPage(this.readingId, page, jpeg, controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  private async send(page: number) {
    try {
      let jpeg: Blob;
      try {
        jpeg = await this.sources[page - 1]!.toJpeg();
      } catch {
        // A picture the browser cannot draw: nothing to send for it.
        this.fail(page, this.retried.has(page));
        return;
      }

      let networkFailures = 0;
      while (this.live && !this.halted) {
        try {
          const summary = await this.sendWithLimit(page, jpeg);
          this.failed.delete(page);
          this.pageFailures.delete(page);
          if (summary.pagesRead.length >= this.latest.pagesRead.length) this.latest = summary;
          this.report({ type: 'page_read', summary: this.latest });
          return;
        } catch (error) {
          const code = error instanceof ApiError ? error.code : 'unexpected_response';
          if (code === 'page_failed') {
            const failures = (this.pageFailures.get(page) ?? 0) + 1;
            this.pageFailures.set(page, failures);
            const allowed = this.retried.has(page) ? MANUAL_FAILURES : AUTOMATIC_FAILURES;
            if (failures < allowed) continue;
          }
          if (code === 'network_error') {
            networkFailures += 1;
            if (networkFailures >= NETWORK_ATTEMPTS) return this.halt('network_error');
            await wait(NETWORK_RETRY_MS);
            continue;
          }
          if (code === 'claude_unavailable' || code === 'reading_gone') return this.halt(code);
          // page_tries_used means none are left; any other answer is not worth another try.
          return this.fail(page, code === 'page_tries_used' || this.retried.has(page));
        }
      }
    } finally {
      this.inFlight.delete(page);
      this.pump();
    }
  }
}
