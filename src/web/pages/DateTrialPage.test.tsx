import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TextLine, TextReader } from '../scan/textReader';
import { DateTrialPage } from './DateTrialPage';

const BEST_BY: TextLine[] = [{ text: 'BEST BY JUN 2027', confidence: 96.4 }];

/** What the fake text reader returns next; a test changes it between reads. */
let lines: TextLine[];
let reader: TextReader & { read: ReturnType<typeof vi.fn> };
let fetchMock: ReturnType<typeof vi.fn>;

/**
 * Lets the fake clock run, in small steps: React shows a new state only when an act() call ends,
 * and the camera going live, a read and the next read all go through such states.
 */
async function run(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 100) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
  }
}

function renderPage() {
  return render(<DateTrialPage load={() => Promise.resolve(reader)} />);
}

beforeEach(() => {
  vi.useFakeTimers();
  lines = BEST_BY;
  reader = { read: vi.fn(() => Promise.resolve(lines)), close: vi.fn(() => Promise.resolve()) };
  fetchMock = vi.fn(() => Promise.reject(new Error('The trial page must not call the server')));
  vi.stubGlobal('fetch', fetchMock);

  const track = { stop: vi.fn(), getCapabilities: () => ({}) };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: () => Promise.resolve(stream) },
  });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  // The date is the phone's own today, so a fixed one keeps "Jun 2027" a date the rules accept.
  vi.setSystemTime(new Date(2026, 11, 14, 12, 0, 0));
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'mediaDevices');
  vi.restoreAllMocks();
});

describe('DateTrialPage', () => {
  it('says what it is and that nothing is saved', async () => {
    renderPage();
    await run(0);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Date reading trial' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Nothing here is saved.')).toBeInTheDocument();
  });

  it('adds a row for each read, with the text, the whole-number confidence and what the rules made of it', async () => {
    renderPage();
    // Camera and reader are ready after the first moments; one read has happened by 100 ms.
    await run(100);

    const rows = within(screen.getByRole('list', { name: 'Reads' })).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('BEST BY JUN 2027');
    expect(rows[0]).toHaveTextContent('96');
    expect(rows[0]).not.toHaveTextContent('96.4');
    expect(rows[0]).toHaveTextContent('Best before · Jun 2027');
  });

  it('says "No date" for text the rules cannot make a date of', async () => {
    lines = [{ text: 'KEEP REFRIGERATED', confidence: 71 }];
    renderPage();
    await run(100);

    const [row] = within(screen.getByRole('list', { name: 'Reads' })).getAllByRole('listitem');
    expect(row).toHaveTextContent('KEEP REFRIGERATED');
    expect(row).toHaveTextContent('71');
    expect(row).toHaveTextContent('No date');
  });

  it('shows text from a label as text, not as markup', async () => {
    lines = [{ text: '<img src=x onerror=alert(1)>', confidence: 50 }];
    renderPage();
    await run(100);

    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });

  it('adds a row saying "No text" for a read that found no text', async () => {
    lines = [];
    renderPage();
    await run(100);

    const rows = within(screen.getByRole('list', { name: 'Reads' })).getAllByRole('listitem');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('No text');
    expect(rows[0]).not.toHaveTextContent('×');
  });

  it('counts reads with the same text on one row, empty reads included', async () => {
    lines = [];
    renderPage();
    await run(1000);
    const reads = reader.read.mock.calls.length;
    expect(reads).toBeGreaterThanOrEqual(3);

    const rows = within(screen.getByRole('list', { name: 'Reads' })).getAllByRole('listitem');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('No text');
    expect(rows[0]).toHaveTextContent(`×${reads}`);
  });

  it('counts repeats of the same text on one row and starts a row for a different text', async () => {
    const A = [{ text: 'KEEP REFRIGERATED', confidence: 80 }];
    const B = [{ text: 'NET WT 12 OZ', confidence: 80 }];
    // Three reads of A, then B for the rest.
    let count = 0;
    reader.read.mockImplementation(() => Promise.resolve(++count <= 3 ? A : B));
    renderPage();
    await run(2000);
    expect(count).toBeGreaterThan(4);

    const rows = within(screen.getByRole('list', { name: 'Reads' })).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('NET WT 12 OZ');
    expect(rows[0]).toHaveTextContent(`×${count - 3}`);
    expect(rows[1]).toHaveTextContent('KEEP REFRIGERATED');
    expect(rows[1]).toHaveTextContent('×3');
  });

  it('adds a new row when the text only matches an older row, not the newest', async () => {
    const A = [{ text: 'KEEP REFRIGERATED', confidence: 80 }];
    const B = [{ text: 'NET WT 12 OZ', confidence: 80 }];
    const sequence = [A, B, A];
    let count = 0;
    reader.read.mockImplementation(() => Promise.resolve(sequence[count++] ?? [...A, ...B]));
    renderPage();
    await run(400);

    const rows = within(screen.getByRole('list', { name: 'Reads' })).getAllByRole('listitem');
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows[2]).toHaveTextContent('KEEP REFRIGERATED');
    expect(rows[1]).toHaveTextContent('NET WT 12 OZ');
    expect(rows[2]).not.toHaveTextContent('×');
    expect(rows[1]).not.toHaveTextContent('×');
  });

  it('keeps the newest 20 reads, newest first', async () => {
    let count = 0;
    reader.read.mockImplementation(() =>
      Promise.resolve([{ text: `READ ${++count}`, confidence: 80 }]),
    );
    renderPage();
    await run(5000);
    expect(count).toBeGreaterThan(25);

    const rows = within(screen.getByRole('list', { name: 'Reads' })).getAllByRole('listitem');
    expect(rows).toHaveLength(20);
    expect(rows[0]).toHaveTextContent(`READ ${count}`);
    expect(rows[19]).toHaveTextContent(`READ ${count - 19}`);
  });

  it('shows an accepted reading above the list, and reads again on request', async () => {
    renderPage();
    await run(2000);

    const accepted = screen.getByRole('region', { name: 'Accepted reading' });
    expect(accepted).toHaveTextContent('Best before · Jun 2027');
    expect(accepted.compareDocumentPosition(screen.getByRole('list', { name: 'Reads' }))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );

    // Reading has stopped for the accepted reading.
    const readsAtAcceptance = reader.read.mock.calls.length;
    await run(2000);
    expect(reader.read).toHaveBeenCalledTimes(readsAtAcceptance);

    lines = [{ text: 'USE BY 3 NOV 2027', confidence: 90 }];
    fireEvent.click(within(accepted).getByRole('button', { name: 'Read again' }));
    await run(2000);

    expect(reader.read.mock.calls.length).toBeGreaterThan(readsAtAcceptance);
    expect(screen.getByRole('region', { name: 'Accepted reading' })).toHaveTextContent(
      'Use by · 3 Nov 2027',
    );
  });

  it('says how long the reading took, and starts the count again on Read again', async () => {
    // The page times reads with performance.now(); this test says what time it is.
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    lines = [{ text: 'KEEP REFRIGERATED', confidence: 90 }];
    renderPage();
    await run(500);
    expect(screen.queryByText(/Accepted after/)).not.toBeInTheDocument();

    clock = 3400;
    lines = BEST_BY;
    await run(2000);
    const accepted = screen.getByRole('region', { name: 'Accepted reading' });
    expect(within(accepted).getByText('Accepted after 3 s')).toBeInTheDocument();

    clock = 10000;
    fireEvent.click(within(accepted).getByRole('button', { name: 'Read again' }));
    expect(screen.queryByText(/Accepted after/)).not.toBeInTheDocument();
    clock = 12000;
    await run(2000);
    expect(screen.getByText('Accepted after 2 s')).toBeInTheDocument();
  });

  it('has no accepted reading before one is accepted', async () => {
    lines = [{ text: 'KEEP REFRIGERATED', confidence: 90 }];
    renderPage();
    await run(2000);
    expect(screen.queryByRole('region', { name: 'Accepted reading' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Read again' })).not.toBeInTheDocument();
  });

  it('asks the server for nothing', async () => {
    renderPage();
    await run(5000);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
