import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadingSummary } from '../../server/bogo-readings';
import * as api from '../api';
import { ApiError } from '../api';
import { bogoAd, bogoState } from './test-bogo';
import { useBogoUpload } from './useBogoUpload';
import * as pdfReader from './pdfReader';

// Nothing here sends a request, draws a canvas or loads pdf.js: the server, the encoder and the
// PDF reader are replaced, and the tests answer each page by hand.
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  startBogoReading: vi.fn(),
  sendBogoPage: vi.fn(),
  finishBogoReading: vi.fn(),
}));
vi.mock('./pageImage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pageImage')>()),
  toJpeg: vi.fn(() => Promise.resolve(new Blob(['jpeg'], { type: 'image/jpeg' }))),
}));
vi.mock('./pdfReader', () => ({ openPdf: vi.fn() }));

const startBogoReading = vi.mocked(api.startBogoReading);
const sendBogoPage = vi.mocked(api.sendBogoPage);
const finishBogoReading = vi.mocked(api.finishBogoReading);
const openPdf = vi.mocked(pdfReader.openPdf);

const ad = new File(['%PDF-1.7'], 'ad.pdf', { type: 'application/pdf' });
const docx = new File(['PK'], 'list.docx', { type: 'application/msword' });
const draft = { storeName: 'Coweta Crossroads', validFrom: '2026-12-09', validTo: '2026-12-15' };

/** One page request the hook has made and the test has not answered yet. */
interface Call {
  page: number;
  settled: boolean;
  ok(): void;
  fail(code: string): void;
}

let calls: Call[];
let read: Set<number>;
let open: Set<number>;
let sentTwiceAtOnce: number[];
let mostAtOnce: number;
let closePdf: ReturnType<typeof vi.fn<() => void>>;
/** How many pages the fake PDF has. */
let pageCount: number;

function summary(): ReadingSummary {
  return {
    readingId: 'rd_1',
    pagesRead: [...read].sort((a, b) => a - b),
    itemCount: read.size * 2,
    validFrom: '2026-12-09',
    validTo: '2026-12-15',
    storeName: 'Coweta Crossroads',
  };
}

beforeEach(() => {
  calls = [];
  read = new Set();
  open = new Set();
  sentTwiceAtOnce = [];
  mostAtOnce = 0;
  closePdf = vi.fn<() => void>();
  pageCount = 3;

  startBogoReading.mockReset().mockResolvedValue(summary());
  finishBogoReading.mockReset().mockResolvedValue(bogoState(bogoAd(['Publix Hummus'])));
  sendBogoPage.mockReset().mockImplementation(
    (_readingId, page, _jpeg, signal) =>
      new Promise<ReadingSummary>((resolve, reject) => {
        if (open.has(page)) sentTwiceAtOnce.push(page);
        open.add(page);
        mostAtOnce = Math.max(mostAtOnce, open.size);
        const call: Call = {
          page,
          settled: false,
          ok() {
            call.settled = true;
            open.delete(page);
            read.add(page);
            resolve(summary());
          },
          fail(code) {
            call.settled = true;
            open.delete(page);
            reject(new ApiError(code, code));
          },
        };
        // A real fetch rejects when it is aborted, and api.ts turns that into network_error.
        signal?.addEventListener('abort', () => call.fail('network_error'));
        calls.push(call);
      }),
  );
  openPdf.mockReset().mockImplementation(() =>
    Promise.resolve({
      pageCount: pageCount,
      renderPage: () => Promise.resolve(document.createElement('canvas')),
      close: closePdf,
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

const unanswered = () => calls.filter((call) => !call.settled);
const pagesOf = (list: Call[]) => list.map((call) => call.page);

function setup(notBought = 0) {
  const onSaved = vi.fn();
  const view = renderHook(() => useBogoUpload({ notBought, onSaved }));
  return { ...view, onSaved };
}
type Setup = ReturnType<typeof setup>;

async function choose(view: Setup, files: File[] = [ad]) {
  await act(async () => {
    view.result.current.choose(files);
  });
}

/** Answers every call the hook makes with success, until it has nothing more to send. */
async function answerAll(view: Setup) {
  for (;;) {
    await waitFor(() => {
      expect(unanswered().length > 0 || view.result.current.state.step !== 'reading').toBe(true);
    });
    const next = unanswered()[0];
    if (!next) return;
    await act(async () => next.ok());
  }
}

/** Two pages: page 1 is read, page 2 fails twice in a row (its automatic send and retry). */
async function pageTwoFailsTwice(view: Setup) {
  await choose(view);
  await waitFor(() => expect(unanswered()).toHaveLength(2));
  await act(async () =>
    unanswered()
      .find((call) => call.page === 1)
      ?.ok(),
  );
  await act(async () =>
    unanswered()
      .find((call) => call.page === 2)
      ?.fail('page_failed'),
  );
  await waitFor(() => expect(unanswered().some((call) => call.page === 2)).toBe(true));
  await act(async () =>
    unanswered()
      .find((call) => call.page === 2)
      ?.fail('page_failed'),
  );
  await waitFor(() => expect(view.result.current.state.step).toBe('summary'));
}

describe('useBogoUpload: sending the pages', () => {
  it('sends at most three pages at once and never one page twice at the same time', async () => {
    pageCount = 8;
    const view = setup();
    await choose(view);

    await waitFor(() => expect(unanswered()).toHaveLength(3));
    expect(pagesOf(unanswered())).toEqual([1, 2, 3]);
    expect(view.result.current.state).toMatchObject({ step: 'reading', total: 8, done: 0 });

    // A free slot is taken by the next page, not by a page already out.
    const first = unanswered()[0];
    await act(async () => first?.ok());
    await waitFor(() => expect(unanswered()).toHaveLength(3));
    expect(pagesOf(unanswered())).toEqual([2, 3, 4]);

    await answerAll(view);

    expect(mostAtOnce).toBe(3);
    expect(sentTwiceAtOnce).toEqual([]);
    expect(pagesOf(calls).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(view.result.current.state).toMatchObject({
      step: 'summary',
      total: 8,
      failed: [],
      summary: { pagesRead: [1, 2, 3, 4, 5, 6, 7, 8] },
    });
  });

  it('sends a failing page twice, then lists it and keeps the third try for Try again', async () => {
    pageCount = 2;
    const view = setup();
    await pageTwoFailsTwice(view);

    expect(calls.filter((call) => call.page === 2)).toHaveLength(2);
    expect(view.result.current.state).toMatchObject({ failed: [2], summary: { pagesRead: [1] } });
    expect(view.result.current.state).not.toHaveProperty('noRetry');
  });

  it('sends the page once more on Try again, and lists no page when it is read', async () => {
    pageCount = 2;
    const view = setup();
    await pageTwoFailsTwice(view);

    await act(async () => {
      view.result.current.retryPage(2);
    });
    await waitFor(() => expect(unanswered()).toHaveLength(1));
    expect(view.result.current.state.step).toBe('reading');
    await act(async () => unanswered()[0]?.ok());

    await waitFor(() => expect(view.result.current.state.step).toBe('summary'));
    expect(calls.filter((call) => call.page === 2)).toHaveLength(3);
    expect(view.result.current.state).toMatchObject({ failed: [], summary: { pagesRead: [1, 2] } });
  });

  it.each(['page_failed', 'page_tries_used'])(
    'offers no more tries when the last one fails with %s, and Save without it still works',
    async (code) => {
      pageCount = 2;
      const view = setup();
      await pageTwoFailsTwice(view);
      await act(async () => {
        view.result.current.retryPage(2);
      });
      await waitFor(() => expect(unanswered()).toHaveLength(1));
      await act(async () => unanswered()[0]?.fail(code));
      await waitFor(() => expect(view.result.current.state.step).toBe('summary'));

      // Sent three times in all, and listed with no try left.
      expect(calls.filter((call) => call.page === 2)).toHaveLength(3);
      expect(view.result.current.state).toMatchObject({ failed: [2], noRetry: [2] });

      await act(async () => {
        view.result.current.retryPage(2);
      });
      expect(calls.filter((call) => call.page === 2)).toHaveLength(3);
      expect(view.result.current.state.step).toBe('summary');

      await act(async () => {
        view.result.current.saveWithout(2);
      });
      expect(view.result.current.state).toMatchObject({ step: 'summary', failed: [] });
    },
  );

  it('counts a page whose picture cannot be made as failed, and sends nothing for it', async () => {
    pageCount = 2;
    const { toJpeg } = await import('./pageImage');
    vi.mocked(toJpeg).mockRejectedValueOnce(new Error('canvas gone'));
    const view = setup();
    await choose(view);

    await waitFor(() => expect(unanswered()).toHaveLength(1));
    expect(pagesOf(calls)).toEqual([2]);
    await act(async () => unanswered()[0]?.ok());

    await waitFor(() => expect(view.result.current.state.step).toBe('summary'));
    expect(view.result.current.state).toMatchObject({ failed: [1], summary: { pagesRead: [2] } });
  });
});

describe('useBogoUpload: stops', () => {
  it.each(['claude_unavailable', 'reading_gone'] as const)(
    'stops at once on %s and sends nothing more',
    async (code) => {
      pageCount = 8;
      const view = setup();
      await choose(view);
      await waitFor(() => expect(unanswered()).toHaveLength(3));

      await act(async () => unanswered()[0]?.fail(code));

      await waitFor(() =>
        expect(view.result.current.state).toEqual({ step: 'stopped', reason: code }),
      );
      // The two pages still out may answer; nothing new is sent after the stop.
      await act(async () => unanswered().forEach((call) => call.ok()));
      expect(calls).toHaveLength(3);
      expect(view.result.current.state.step).toBe('stopped');
    },
  );

  it('sends again after 2 seconds when the network fails, and stops after the third failure', async () => {
    pageCount = 1;
    const view = setup();
    await choose(view);
    await waitFor(() => expect(unanswered()).toHaveLength(1));
    vi.useFakeTimers();

    await act(async () => unanswered()[0]?.fail('network_error'));
    expect(calls).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(1_900));
    expect(calls).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(calls).toHaveLength(2);

    await act(async () => unanswered()[0]?.fail('network_error'));
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(calls).toHaveLength(3);
    expect(view.result.current.state.step).toBe('reading');

    await act(async () => unanswered()[0]?.fail('network_error'));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));

    expect(calls).toHaveLength(3);
    expect(view.result.current.state).toEqual({ step: 'stopped', reason: 'network_error' });
  });

  it('resumes with only the pages that are not read yet', async () => {
    pageCount = 3;
    const view = setup();
    await choose(view);
    await waitFor(() => expect(unanswered()).toHaveLength(3));
    await act(async () =>
      unanswered()
        .find((call) => call.page === 1)
        ?.ok(),
    );
    await act(async () =>
      unanswered()
        .find((call) => call.page === 2)
        ?.ok(),
    );
    await act(async () =>
      unanswered()
        .find((call) => call.page === 3)
        ?.fail('claude_unavailable'),
    );
    await waitFor(() => expect(view.result.current.state.step).toBe('stopped'));

    await act(async () => {
      view.result.current.resume();
    });

    await waitFor(() => expect(unanswered()).toHaveLength(1));
    expect(pagesOf(calls)).toEqual([1, 2, 3, 3]);
    expect(view.result.current.state).toMatchObject({ step: 'reading', total: 3, done: 2 });
    await act(async () => unanswered()[0]?.ok());
    await waitFor(() => expect(view.result.current.state.step).toBe('summary'));
  });
});

describe('useBogoUpload: before anything is sent', () => {
  it('asks first when items are not bought, and sends nothing until Replace', async () => {
    const view = setup(3);
    await choose(view);

    expect(view.result.current.state).toEqual({ step: 'confirm_replace', notBought: 3 });
    expect(openPdf).not.toHaveBeenCalled();
    expect(startBogoReading).not.toHaveBeenCalled();

    await act(async () => {
      view.result.current.confirmReplace();
    });
    await waitFor(() => expect(startBogoReading).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(view.result.current.state.step).toBe('reading'));
  });

  it('Cancel on the question changes nothing', async () => {
    const view = setup(3);
    await choose(view);

    await act(async () => {
      view.result.current.cancel();
    });

    expect(view.result.current.state).toEqual({ step: 'idle' });
    expect(startBogoReading).not.toHaveBeenCalled();
  });

  it('refuses a Word file with its sentence code, and starts no reading', async () => {
    const view = setup();
    await choose(view, [docx]);

    await waitFor(() =>
      expect(view.result.current.state).toEqual({ step: 'refused', code: 'unsupported_file' }),
    );
    expect(startBogoReading).not.toHaveBeenCalled();
    expect(sendBogoPage).not.toHaveBeenCalled();
  });

  it('shows the server code when the reading cannot start', async () => {
    startBogoReading.mockRejectedValue(new ApiError('bogo_off', 'off'));
    const view = setup();
    await choose(view);

    await waitFor(() =>
      expect(view.result.current.state).toEqual({ step: 'refused', code: 'bogo_off' }),
    );
    expect(sendBogoPage).not.toHaveBeenCalled();
    expect(closePdf).toHaveBeenCalled();
  });
});

describe('useBogoUpload: cancelling', () => {
  it('drops the upload, sends no more pages and ignores the answers still coming', async () => {
    pageCount = 8;
    const view = setup();
    await choose(view);
    await waitFor(() => expect(unanswered()).toHaveLength(3));

    await act(async () => {
      view.result.current.cancel();
    });
    await act(async () => unanswered().forEach((call) => call.ok()));

    expect(calls).toHaveLength(3);
    expect(view.result.current.state).toEqual({ step: 'idle' });
    expect(finishBogoReading).not.toHaveBeenCalled();
    expect(closePdf).toHaveBeenCalledTimes(1);
  });
});

describe('useBogoUpload: saving', () => {
  async function toSummary(view: Setup) {
    await choose(view);
    await answerAll(view);
    await waitFor(() => expect(view.result.current.state.step).toBe('summary'));
  }

  it('saves the draft, hands the new state over and ends', async () => {
    pageCount = 2;
    const saved = bogoState(bogoAd(['Publix Hummus']));
    finishBogoReading.mockResolvedValue(saved);
    const view = setup();
    await toSummary(view);
    expect(view.result.current.state).toMatchObject({ draft });

    await act(async () => {
      view.result.current.setDraft({ ...draft, storeName: 'Newnan' });
    });
    await act(async () => {
      view.result.current.save();
    });

    await waitFor(() => expect(view.onSaved).toHaveBeenCalledWith(saved));
    expect(finishBogoReading).toHaveBeenCalledWith('rd_1', { ...draft, storeName: 'Newnan' });
    expect(view.result.current.state).toEqual({ step: 'idle' });
    expect(closePdf).toHaveBeenCalledTimes(1);
  });

  it('does not save dates that are not valid', async () => {
    pageCount = 1;
    const view = setup();
    await toSummary(view);
    await act(async () => {
      view.result.current.setDraft({ ...draft, validTo: '2026-12-01' });
    });

    await act(async () => {
      view.result.current.save();
    });

    expect(finishBogoReading).not.toHaveBeenCalled();
    expect(view.result.current.state.step).toBe('summary');
  });

  it('returns to the summary with the problem when the save does not go through', async () => {
    pageCount = 1;
    finishBogoReading.mockRejectedValue(new ApiError('network_error', 'down'));
    const view = setup();
    await toSummary(view);

    await act(async () => {
      view.result.current.save();
    });

    await waitFor(() =>
      expect(view.result.current.state).toMatchObject({
        step: 'summary',
        draft,
        problem: 'network_error',
      }),
    );
    expect(view.onSaved).not.toHaveBeenCalled();
  });

  it('stops with reading_gone when the reading was lost before the save', async () => {
    pageCount = 1;
    finishBogoReading.mockRejectedValue(new ApiError('reading_gone', 'gone'));
    const view = setup();
    await toSummary(view);

    await act(async () => {
      view.result.current.save();
    });

    await waitFor(() =>
      expect(view.result.current.state).toEqual({ step: 'stopped', reason: 'reading_gone' }),
    );
  });

  it('does not save while a page is out, and Save without it drops the failed page', async () => {
    pageCount = 2;
    const view = setup();
    await pageTwoFailsTwice(view);

    await act(async () => {
      view.result.current.retryPage(2);
    });
    await waitFor(() => expect(unanswered()).toHaveLength(1));
    // The retried page is out: the state is `reading`, and a save asked for now is ignored.
    await act(async () => {
      view.result.current.save();
    });
    expect(finishBogoReading).not.toHaveBeenCalled();

    await act(async () => unanswered()[0]?.fail('page_failed'));
    await waitFor(() => expect(view.result.current.state).toMatchObject({ failed: [2] }));
    await act(async () => {
      view.result.current.saveWithout(2);
    });
    expect(view.result.current.state).toMatchObject({ step: 'summary', failed: [] });
  });
});

describe('useBogoUpload: the time limit on a page', () => {
  it('gives up on a send that hangs after 120 seconds and treats it as a lost connection', async () => {
    pageCount = 1;
    vi.useFakeTimers();
    const view = setup();
    // The PDF is read from memory here: a real file read would wait on the fake clock.
    const quick = Object.assign(new File(['%PDF'], 'ad.pdf', { type: 'application/pdf' }), {
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)),
    });
    await act(async () => {
      view.result.current.choose([quick]);
    });
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(calls).toHaveLength(1);

    // The fetch never answers. Just short of the limit it is still waiting.
    await act(async () => vi.advanceTimersByTimeAsync(119_000));
    expect(unanswered()).toHaveLength(1);
    // At 120 s it is aborted; 2 s later the page is sent again.
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(unanswered()).toHaveLength(0);
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(calls).toHaveLength(2);

    // The second and third sends hang too: the upload stops, with Try again on offer.
    await act(async () => vi.advanceTimersByTimeAsync(122_000));
    expect(calls).toHaveLength(3);
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(view.result.current.state).toEqual({ step: 'stopped', reason: 'network_error' });
    expect(calls).toHaveLength(3);
  });
});

describe('useBogoUpload: checking the files before asking', () => {
  it('refuses a Word file at once, with items to buy, and never shows the Replace question', async () => {
    const view = setup(3);
    await choose(view, [docx]);

    expect(view.result.current.state).toEqual({ step: 'refused', code: 'unsupported_file' });
    expect(startBogoReading).not.toHaveBeenCalled();
  });

  it('refuses more than 40 files at once', async () => {
    const view = setup(3);
    const shots = Array.from(
      { length: 41 },
      (_, i) => new File(['x'], `s${i}.png`, { type: 'image/png' }),
    );
    await choose(view, shots);

    expect(view.result.current.state).toEqual({ step: 'refused', code: 'too_many_pages' });
  });
});

describe('useBogoUpload: a quick Cancel', () => {
  it('starts no reading on the server when Cancel comes while the pages are being prepared', async () => {
    let finishOpening: (pdf: pdfReader.OpenPdf) => void = () => {};
    openPdf.mockImplementationOnce(
      () => new Promise<pdfReader.OpenPdf>((resolve) => (finishOpening = resolve)),
    );
    const view = setup();
    await choose(view);
    await waitFor(() => expect(openPdf).toHaveBeenCalled());

    await act(async () => {
      view.result.current.cancel();
    });
    await act(async () => {
      finishOpening({
        pageCount: 2,
        renderPage: () => Promise.reject(new Error('no')),
        close: closePdf,
      });
    });

    expect(startBogoReading).not.toHaveBeenCalled();
    expect(closePdf).toHaveBeenCalledTimes(1);
    expect(view.result.current.state).toEqual({ step: 'idle' });
  });
});

describe('useBogoUpload: a page that failed before a stop', () => {
  it('gets at most one more automatic send after a resume, so the third try is left for the person', async () => {
    pageCount = 3;
    const view = setup();
    await choose(view);
    await waitFor(() => expect(unanswered()).toHaveLength(3));
    // Page 2 stops the reading first; then page 1 answers page_failed and is left unsent.
    await act(async () =>
      unanswered()
        .find((call) => call.page === 2)
        ?.fail('claude_unavailable'),
    );
    await act(async () =>
      unanswered()
        .find((call) => call.page === 1)
        ?.fail('page_failed'),
    );
    await act(async () =>
      unanswered()
        .find((call) => call.page === 3)
        ?.ok(),
    );
    await waitFor(() => expect(view.result.current.state.step).toBe('stopped'));
    expect(calls.filter((call) => call.page === 1)).toHaveLength(1);

    await act(async () => {
      view.result.current.resume();
    });
    await waitFor(() => expect(unanswered().some((call) => call.page === 1)).toBe(true));
    await act(async () =>
      unanswered()
        .find((call) => call.page === 1)
        ?.fail('page_failed'),
    );
    await act(async () =>
      unanswered()
        .find((call) => call.page === 2)
        ?.ok(),
    );
    await waitFor(() => expect(view.result.current.state.step).toBe('summary'));

    // Two sends of page 1 in all (one before the stop, one after), then it is listed with its
    // third try still to come.
    expect(calls.filter((call) => call.page === 1)).toHaveLength(2);
    expect(view.result.current.state).toMatchObject({ failed: [1] });
    expect(view.result.current.state).not.toHaveProperty('noRetry');
  });
});

describe('useBogoUpload: the draft through a retry', () => {
  it('keeps what the person typed when Try again finishes the reading again', async () => {
    pageCount = 2;
    const view = setup();
    await pageTwoFailsTwice(view);
    const edited = { storeName: 'Newnan', validFrom: '2026-12-10', validTo: '2026-12-16' };
    await act(async () => {
      view.result.current.setDraft(edited);
    });

    await act(async () => {
      view.result.current.retryPage(2);
    });
    await waitFor(() => expect(unanswered()).toHaveLength(1));
    await act(async () => unanswered()[0]?.ok());
    await waitFor(() => expect(view.result.current.state.step).toBe('summary'));

    expect(view.result.current.state).toMatchObject({ failed: [], draft: edited });
  });
});
