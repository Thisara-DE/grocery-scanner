import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadingSummary } from '../../server/bogo-readings';
import * as api from '../api';
import { bogoAd, bogoState } from '../bogo/test-bogo';
import type { UploadState } from '../bogo/bogoUpload';
import type { BogoUploadControls } from '../bogo/useBogoUpload';
import { messageFor } from '../messages';
import { tabIsHeld } from '../tabSwipe';
import { BogoUpload, BogoUploadView } from './BogoUpload';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  startBogoReading: vi.fn(),
  sendBogoPage: vi.fn(),
  finishBogoReading: vi.fn(),
}));
vi.mock('../bogo/pageImage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../bogo/pageImage')>()),
  toJpeg: vi.fn(() => Promise.resolve(new Blob(['jpeg'], { type: 'image/jpeg' }))),
}));
vi.mock('../bogo/pdfReader', () => ({ openPdf: vi.fn() }));

const summaryOf = (overrides: Partial<ReadingSummary> = {}): ReadingSummary => ({
  readingId: 'rd_1',
  pagesRead: [1, 2, 3],
  itemCount: 34,
  validFrom: '2026-12-09',
  validTo: '2026-12-15',
  storeName: 'Coweta Crossroads',
  ...overrides,
});

function summaryState(overrides: Partial<Extract<UploadState, { step: 'summary' }>> = {}) {
  return {
    step: 'summary',
    total: 3,
    failed: [],
    summary: summaryOf(),
    draft: { storeName: 'Coweta Crossroads', validFrom: '2026-12-09', validTo: '2026-12-15' },
    ...overrides,
  } satisfies UploadState;
}

/** The controls with every action a spy, so a test can see what a click asked for. */
function controls(state: UploadState): BogoUploadControls {
  return {
    state,
    choose: vi.fn(),
    confirmReplace: vi.fn(),
    cancel: vi.fn(),
    resume: vi.fn(),
    retryPage: vi.fn(),
    saveWithout: vi.fn(),
    setDraft: vi.fn(),
    save: vi.fn(),
  };
}

const view = (state: UploadState) => {
  const upload = controls(state);
  render(<BogoUploadView upload={upload} />);
  return upload;
};

describe('BogoUploadView: the steps', () => {
  it('offers the upload button when idle, and a file input for a PDF or pictures', async () => {
    const upload = view({ step: 'idle' });
    const input = screen.getByLabelText('Weekly ad files') as HTMLInputElement;

    expect(input.accept).toBe('application/pdf,image/*');
    expect(input.multiple).toBe(true);
    expect(screen.getByRole('button', { name: 'Upload weekly ad' })).toBeEnabled();

    const file = new File(['x'], 'ad.pdf', { type: 'application/pdf' });
    await userEvent.upload(input, file);
    expect(upload.choose).toHaveBeenCalledWith([file]);
  });

  it('asks before replacing the current ad', async () => {
    const upload = view({ step: 'confirm_replace', notBought: 3 });

    expect(
      screen.getByText(
        'This replaces the current ad and its To buy list. 3 items are not bought yet.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upload weekly ad' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Replace' }));
    expect(upload.confirmReplace).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Keep the current ad' }));
    expect(upload.cancel).toHaveBeenCalled();
  });

  it('says "1 item is" when one item is not bought', () => {
    view({ step: 'confirm_replace', notBought: 1 });
    expect(
      screen.getByText(
        'This replaces the current ad and its To buy list. 1 item is not bought yet.',
      ),
    ).toBeInTheDocument();
  });

  it('shows "Reading page 7 of 21 · 12 BOGO items so far"', () => {
    view({ step: 'reading', total: 21, done: 6, itemCount: 12, failed: [] });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Reading page 7 of 21 · 12 BOGO items so far',
    );
  });

  it('never shows a page number past the last one', () => {
    view({ step: 'reading', total: 3, done: 3, itemCount: 1, failed: [] });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Reading page 3 of 3 · 1 BOGO item so far',
    );
  });

  it('cancels from the progress line', async () => {
    const upload = view({ step: 'reading', total: 3, done: 1, itemCount: 2, failed: [] });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(upload.cancel).toHaveBeenCalled();
  });

  it.each([
    [
      'claude_unavailable',
      'Claude cannot be reached right now, so reading stopped. Nothing was changed.',
    ],
    ['network_error', messageFor('network_error')],
  ] as const)('shows the sentence for %s, with Try again', async (reason, sentence) => {
    const upload = view({ step: 'stopped', reason });

    expect(screen.getByText(sentence)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(upload.resume).toHaveBeenCalled();
  });

  it('says the reading was lost, with no Try again', () => {
    view({ step: 'stopped', reason: 'reading_gone' });

    expect(screen.getByText('The reading was lost. Start again.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('shows the sentence of a refused file and lets it be closed', async () => {
    const upload = view({ step: 'refused', code: 'unsupported_file' });

    expect(screen.getByRole('alert')).toHaveTextContent(messageFor('unsupported_file'));
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(upload.cancel).toHaveBeenCalled();
  });
});

describe('BogoUploadView: holding the tab against a swipe (F31)', () => {
  // Leaving the tab drops the upload (useBogoUpload), and the pages already read cost Claude
  // calls, so a sideways swipe must not change tab while the panel is open.
  const open: UploadState[] = [
    { step: 'confirm_replace', notBought: 2 },
    { step: 'preparing' },
    { step: 'reading', total: 12, done: 3, itemCount: 31, failed: [] },
    { step: 'stopped', reason: 'reading_gone' },
    summaryState(),
    { step: 'saving' },
    { step: 'refused', code: 'unsupported_file' },
  ];

  it.each(open.map((state) => [state.step, state] as const))(
    'holds the tab while the panel is open at %s',
    (_step, state) => {
      view(state);
      expect(tabIsHeld(document)).toBe(true);
    },
  );

  it('lets go when idle', () => {
    view({ step: 'idle' });
    expect(tabIsHeld(document)).toBe(false);
  });
});

describe('BogoUploadView: the summary', () => {
  it('shows what was found, with the store and the dates to change', () => {
    view(summaryState());

    expect(screen.getByRole('heading', { name: 'Found 34 BOGO items' })).toBeInTheDocument();
    expect(screen.getByLabelText('Store')).toHaveValue('Coweta Crossroads');
    expect(screen.getByLabelText('Sale starts')).toHaveValue('2026-12-09');
    expect(screen.getByLabelText('Sale ends')).toHaveValue('2026-12-15');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('hands every change of a field to setDraft', async () => {
    const upload = view(summaryState());

    await userEvent.type(screen.getByLabelText('Store'), '!');

    expect(upload.setDraft).toHaveBeenLastCalledWith({
      storeName: 'Coweta Crossroads!',
      validFrom: '2026-12-09',
      validTo: '2026-12-15',
    });
  });

  it('keeps Save disabled until the dates are valid', () => {
    view(
      summaryState({
        draft: { storeName: '', validFrom: '2026-12-15', validTo: '2026-12-09' },
      }),
    );
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('keeps Save disabled while a date is empty', () => {
    view(summaryState({ draft: { storeName: '', validFrom: '', validTo: '' } }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('says nothing was saved when no items were found', () => {
    view(summaryState({ summary: summaryOf({ itemCount: 0 }) }));

    expect(
      screen.getByText('No buy-one-get-one-free deals were found, so nothing was saved.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('lists a page that could not be read, with Try again and Save without it', async () => {
    const upload = view(summaryState({ failed: [7] }));
    const line = screen.getByText('Page 7 could not be read.').closest('li');
    if (line === null) throw new Error('no line for page 7');

    await userEvent.click(within(line).getByRole('button', { name: 'Try again' }));
    expect(upload.retryPage).toHaveBeenCalledWith(7);
    await userEvent.click(within(line).getByRole('button', { name: 'Save without it' }));
    expect(upload.saveWithout).toHaveBeenCalledWith(7);
  });

  it('offers no Try again for a page that has no try left, but still Save without it', async () => {
    const upload = view(summaryState({ failed: [7, 9], noRetry: [9] }));
    const line = screen.getByText('Page 9 could not be read.').closest('li');
    if (line === null) throw new Error('no line for page 9');

    expect(within(line).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    await userEvent.click(within(line).getByRole('button', { name: 'Save without it' }));
    expect(upload.saveWithout).toHaveBeenCalledWith(9);
    const other = screen.getByText('Page 7 could not be read.').closest('li');
    expect(within(other as HTMLElement).getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  it('shows why the last Save did not go through', () => {
    view(summaryState({ problem: 'invalid_dates' }));
    expect(screen.getByRole('alert')).toHaveTextContent(messageFor('invalid_dates'));
  });

  it('asks the hook to save', async () => {
    const upload = view(summaryState());
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(upload.save).toHaveBeenCalled();
  });

  it('shows the save as it happens, with nothing to press', () => {
    view({ step: 'saving' });
    expect(screen.getByRole('status')).toHaveTextContent('Saving the ad…');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('BogoUpload: the whole way', () => {
  beforeEach(() => {
    vi.mocked(api.startBogoReading)
      .mockReset()
      .mockResolvedValue(summaryOf({ pagesRead: [], itemCount: 0 }));
    vi.mocked(api.sendBogoPage)
      .mockReset()
      .mockResolvedValue(summaryOf({ pagesRead: [1], itemCount: 34 }));
    vi.mocked(api.finishBogoReading).mockReset();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.resolve({ width: 800, height: 600, close: vi.fn() })),
    );
  });

  it('reads the pictures chosen, and Save calls onSaved with the new state', async () => {
    const saved = bogoState(bogoAd(['Publix Hummus']));
    vi.mocked(api.finishBogoReading).mockResolvedValue(saved);
    const onSaved = vi.fn();
    render(<BogoUpload notBought={0} onSaved={onSaved} />);

    await userEvent.upload(
      screen.getByLabelText('Weekly ad files'),
      new File(['x'], 'page.jpg', { type: 'image/jpeg' }),
    );

    expect(await screen.findByRole('heading', { name: 'Found 34 BOGO items' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
    expect(api.finishBogoReading).toHaveBeenCalledWith('rd_1', {
      storeName: 'Coweta Crossroads',
      validFrom: '2026-12-09',
      validTo: '2026-12-15',
    });
    expect(await screen.findByRole('button', { name: 'Upload weekly ad' })).toBeInTheDocument();
  });

  it('refuses a Word file with its sentence, and sends nothing', async () => {
    const user = userEvent.setup({ applyAccept: false });
    render(<BogoUpload notBought={0} onSaved={vi.fn()} />);

    await user.upload(
      screen.getByLabelText('Weekly ad files'),
      new File(['PK'], 'list.docx', { type: 'application/msword' }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(messageFor('unsupported_file'));
    expect(api.startBogoReading).not.toHaveBeenCalled();
  });
});

describe('BogoUploadView: focus and names', () => {
  const draw = (state: UploadState) => <BogoUploadView upload={controls(state)} />;

  it('moves focus to the heading of the Replace question, the summary and a stopped state', () => {
    const { rerender } = render(draw({ step: 'idle' }));

    rerender(draw({ step: 'confirm_replace', notBought: 3 }));
    expect(screen.getByRole('heading', { name: 'Replace the current ad?' })).toHaveFocus();

    rerender(draw({ step: 'reading', total: 3, done: 1, itemCount: 2, failed: [] }));
    rerender(draw(summaryState()));
    expect(screen.getByRole('heading', { name: 'Found 34 BOGO items' })).toHaveFocus();

    rerender(draw({ step: 'stopped', reason: 'network_error' }));
    expect(screen.getByRole('heading', { name: 'Reading stopped' })).toHaveFocus();
  });

  it('names the Replace question as a region', () => {
    render(draw({ step: 'confirm_replace', notBought: 3 }));
    expect(screen.getByRole('region', { name: 'Replace the current ad?' })).toBeInTheDocument();
  });

  it('puts focus back on the Upload weekly ad button when the upload ends', () => {
    const { rerender } = render(draw({ step: 'saving' }));
    expect(document.body).toHaveFocus();

    rerender(draw({ step: 'idle' }));

    expect(screen.getByRole('button', { name: 'Upload weekly ad' })).toHaveFocus();
  });

  it('does not take focus when the page opens with nothing under way', () => {
    render(draw({ step: 'idle' }));
    expect(screen.getByRole('button', { name: 'Upload weekly ad' })).not.toHaveFocus();
  });
});
