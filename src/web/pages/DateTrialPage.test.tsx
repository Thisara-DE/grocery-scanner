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
