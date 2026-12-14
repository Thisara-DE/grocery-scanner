import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Detector } from '../scan/detector';
import type { TextLine, TextReader } from '../scan/textReader';
import { IDLE_STOP_MS } from '../scan/useCameraReader';
import { SLOW_MS } from '../scan/useDateReader';
import { CameraReader } from './CameraReader';

const CODE = '036000291452';
const OTHER = '5012345678900';

/** What the fake camera currently "sees". The fake detector reads it on every frame. */
let scene: { value: string | null };
let tracks: { stop: ReturnType<typeof vi.fn>; applyConstraints: ReturnType<typeof vi.fn> }[];
let getUserMedia: ReturnType<typeof vi.fn>;
let capabilities: Record<string, unknown>;

function makeStream() {
  const track = {
    stop: vi.fn(),
    applyConstraints: vi.fn(() => Promise.resolve()),
    getCapabilities: () => capabilities,
  };
  tracks.push(track);
  return { getTracks: () => [track], getVideoTracks: () => [track] };
}

function makeLoad(profile: Detector['profile'] = 'camera_builtin') {
  const detector: Detector = { profile, detect: () => Promise.resolve(scene.value) };
  return vi.fn(() => Promise.resolve(detector));
}

/** Lets the fake clock run: about sixty frames a second, each one waiting for its detect. */
async function run(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
const FRAME = 20;

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  scene = { value: null };
  tracks = [];
  capabilities = {};
  getUserMedia = vi.fn(() => Promise.resolve(makeStream()));
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'mediaDevices');
  Reflect.deleteProperty(navigator, 'vibrate');
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  vi.restoreAllMocks();
});

describe('CameraReader', () => {
  it('asks for the rear camera, without sound', async () => {
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} />);
    await run(FRAME);
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    });
  });

  it('says it is starting, then ready', async () => {
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Starting the camera…');
    await run(FRAME);
    expect(screen.getByRole('status')).toHaveTextContent('Ready for the next barcode.');
  });

  it('reports a code once after three matching frames, with the reader profile', async () => {
    const onCode = vi.fn();
    render(<CameraReader onCode={onCode} load={makeLoad('camera_library')} />);
    await run(FRAME);

    scene.value = CODE;
    await run(FRAME * 10);

    expect(onCode).toHaveBeenCalledTimes(1);
    expect(onCode).toHaveBeenCalledWith(CODE, 'camera_library');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Read. Move it away, then show the next one.',
    );
  });

  it('goes back to ready once the barcode has been out of view', async () => {
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} />);
    await run(FRAME);
    scene.value = CODE;
    await run(FRAME * 5);
    scene.value = null;
    await run(2000);
    // The "gone" gap is judged at the next barcode frame, but the message follows the gap itself.
    expect(screen.getByRole('status')).toHaveTextContent('Ready for the next barcode.');
  });

  it('does not report a second package that is shown with no empty gap', async () => {
    const onCode = vi.fn();
    render(<CameraReader onCode={onCode} load={makeLoad()} />);
    await run(FRAME);
    scene.value = CODE;
    await run(FRAME * 6);
    scene.value = OTHER;
    await run(FRAME * 6);
    scene.value = CODE;
    await run(FRAME * 6);
    expect(onCode.mock.calls.map(([code]) => code)).toEqual([CODE, OTHER]);
  });

  it('buzzes briefly when a code is read, where the device can', async () => {
    const vibrate = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrate });
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} />);
    await run(FRAME);
    scene.value = CODE;
    await run(FRAME * 10);
    expect(vibrate).toHaveBeenCalledWith(80);
  });

  it('reports nothing while paused, and keeps a reported code blocked after resuming', async () => {
    const onCode = vi.fn();
    const load = makeLoad();
    const { rerender } = render(<CameraReader onCode={onCode} load={load} />);
    await run(FRAME);
    scene.value = CODE;
    await run(FRAME * 10);
    expect(onCode).toHaveBeenCalledTimes(1);

    rerender(<CameraReader onCode={onCode} load={load} paused />);
    // A long pause must not count as an empty gap: the package may never have left the view.
    await run(5000);
    rerender(<CameraReader onCode={onCode} load={load} />);
    await run(FRAME * 10);
    expect(onCode).toHaveBeenCalledTimes(1);

    // Only a real gap with nothing in view lets the same code count again.
    scene.value = null;
    await run(2000);
    scene.value = CODE;
    await run(FRAME * 10);
    expect(onCode).toHaveBeenCalledTimes(2);
  });

  it('reports nothing for a code that shows only while paused', async () => {
    const onCode = vi.fn();
    const load = makeLoad();
    render(<CameraReader onCode={onCode} load={load} paused />);
    await run(FRAME);
    scene.value = CODE;
    await run(FRAME * 10);
    expect(onCode).not.toHaveBeenCalled();
  });

  it('shows the cannot-be-used line when the camera is refused', async () => {
    getUserMedia.mockRejectedValue(new DOMException('No', 'NotAllowedError'));
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} />);
    await run(FRAME);
    expect(screen.getByRole('status')).toHaveTextContent(
      'The camera cannot be used here. You can type the barcode below.',
    );
    // A refused prompt can be a swiped-away one, so the button stays for a try from scratch.
    expect(screen.getByRole('button', { name: 'Start camera' })).toBeInTheDocument();
  });

  it('asks for the camera again when Start camera is pressed after a refusal', async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException('No', 'NotAllowedError'));
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} />);
    await run(FRAME);
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Start camera' }));
    await run(FRAME);

    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status')).toHaveTextContent('Ready for the next barcode.');
    expect(screen.queryByRole('button', { name: 'Start camera' })).not.toBeInTheDocument();
  });

  it('loads the reader again when Start camera is pressed after it failed to load', async () => {
    const detector: Detector = {
      profile: 'camera_library',
      detect: () => Promise.resolve(scene.value),
    };
    const load = vi
      .fn<() => Promise<Detector>>()
      .mockRejectedValueOnce(new Error('wasm download failed'))
      .mockResolvedValue(detector);
    const onCode = vi.fn();
    render(<CameraReader onCode={onCode} load={load} />);
    await run(FRAME);
    expect(screen.getByRole('status')).toHaveTextContent('The camera cannot be used here.');
    expect(load).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Start camera' }));
    await run(FRAME);
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status')).toHaveTextContent('Ready for the next barcode.');

    scene.value = CODE;
    await run(FRAME * 10);
    expect(onCode).toHaveBeenCalledWith(CODE, 'camera_library');
  });

  it('shows the same line when the device has no camera API at all', async () => {
    Reflect.deleteProperty(navigator, 'mediaDevices');
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} />);
    await run(FRAME);
    expect(screen.getByRole('status')).toHaveTextContent(
      'The camera cannot be used here. You can type the barcode below.',
    );
  });

  it('shows the same line, and stops the camera, when the reader cannot load', async () => {
    const load = vi.fn(() => Promise.reject(new Error('offline')));
    render(<CameraReader onCode={vi.fn()} load={load} />);
    await run(FRAME);
    expect(screen.getByRole('status')).toHaveTextContent('The camera cannot be used here.');
    expect(tracks[0]?.stop).toHaveBeenCalled();
  });

  it('shows the cannot-be-used line when the reader fails on every frame', async () => {
    const load = vi.fn(() =>
      Promise.resolve<Detector>({
        profile: 'camera_library',
        detect: () => Promise.reject(new Error('wasm missing')),
      }),
    );
    render(<CameraReader onCode={vi.fn()} load={load} />);
    await run(FRAME * 100);
    expect(screen.getByRole('status')).toHaveTextContent(
      'The camera cannot be used here. You can type the barcode below.',
    );
    expect(tracks[0]?.stop).toHaveBeenCalled();
  });

  it('treats a few failed frames among good ones as empty frames', async () => {
    const onCode = vi.fn();
    let frame = 0;
    const load = vi.fn(() =>
      Promise.resolve<Detector>({
        profile: 'camera_builtin',
        // Every other frame fails, for far longer than the limit on failures in a row.
        detect: () =>
          frame++ % 2 === 0 ? Promise.reject(new Error('no picture')) : Promise.resolve(CODE),
      }),
    );
    render(<CameraReader onCode={onCode} load={load} />);
    await run(FRAME * 200);
    expect(screen.getByRole('status')).not.toHaveTextContent('cannot be used');
    expect(onCode).toHaveBeenCalledWith(CODE, 'camera_builtin');
  });

  it('stops the camera after 60 seconds with nothing accepted, and starts it again on request', async () => {
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} />);
    await run(FRAME);
    expect(tracks).toHaveLength(1);

    await run(60_000);
    expect(tracks[0]?.stop).toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('The camera stopped to save battery.');

    fireEvent.click(screen.getByRole('button', { name: 'Start camera' }));
    await run(FRAME);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status')).toHaveTextContent('Ready for the next barcode.');
    expect(screen.queryByRole('button', { name: 'Start camera' })).not.toBeInTheDocument();
  });

  it('does not stop for idleness while codes keep being accepted', async () => {
    const onCode = vi.fn();
    render(<CameraReader onCode={onCode} load={makeLoad()} />);
    await run(FRAME);
    for (let i = 0; i < 4; i += 1) {
      scene.value = null;
      await run(2000);
      scene.value = i % 2 === 0 ? CODE : OTHER;
      await run(20_000);
    }
    // 80 s have passed but a code was read within every 22 s.
    expect(tracks[0]?.stop).not.toHaveBeenCalled();
  });

  it('does not count paused time towards the idle stop', async () => {
    const load = makeLoad();
    const { rerender } = render(<CameraReader onCode={vi.fn()} load={load} paused />);
    await run(90_000);
    expect(tracks[0]?.stop).not.toHaveBeenCalled();
    rerender(<CameraReader onCode={vi.fn()} load={load} />);
    await run(30_000);
    expect(tracks[0]?.stop).not.toHaveBeenCalled();
  });

  it('stops every track when it is unmounted', async () => {
    const { unmount } = render(<CameraReader onCode={vi.fn()} load={makeLoad()} />);
    await run(FRAME);
    unmount();
    expect(tracks[0]?.stop).toHaveBeenCalled();
  });

  it('stops a camera that arrives after it was unmounted', async () => {
    let grant: (stream: ReturnType<typeof makeStream>) => void = () => {};
    getUserMedia.mockReturnValue(new Promise((resolve) => (grant = resolve)));
    const { unmount } = render(<CameraReader onCode={vi.fn()} load={makeLoad()} />);
    unmount();
    await act(async () => grant(makeStream()));
    expect(tracks[0]?.stop).toHaveBeenCalled();
  });

  it('stops every track when the page is hidden, and opens the camera again when it is shown', async () => {
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} />);
    await run(FRAME);

    setVisibility('hidden');
    expect(tracks[0]?.stop).toHaveBeenCalled();

    setVisibility('visible');
    await run(FRAME);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status')).toHaveTextContent('Ready for the next barcode.');
  });

  it('keeps a reported code blocked across a hidden page', async () => {
    const onCode = vi.fn();
    render(<CameraReader onCode={onCode} load={makeLoad()} />);
    await run(FRAME);
    scene.value = CODE;
    await run(FRAME * 10);
    expect(onCode).toHaveBeenCalledTimes(1);

    setVisibility('hidden');
    await run(5000);
    setVisibility('visible');
    await run(FRAME * 10);
    expect(onCode).toHaveBeenCalledTimes(1);
  });

  it('offers the light only when the camera reports a torch', async () => {
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} />);
    await run(FRAME);
    expect(screen.queryByRole('button', { name: 'Light' })).not.toBeInTheDocument();
  });

  it('turns the light on and off', async () => {
    capabilities = { torch: true };
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} />);
    await run(FRAME);

    const light = screen.getByRole('button', { name: 'Light' });
    expect(light).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(light);
    await run(0);
    expect(tracks[0]?.applyConstraints).toHaveBeenLastCalledWith({ advanced: [{ torch: true }] });
    expect(light).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(light);
    await run(0);
    expect(tracks[0]?.applyConstraints).toHaveBeenLastCalledWith({ advanced: [{ torch: false }] });
  });
});

describe('CameraReader reading dates', () => {
  /**
   * Runs the clock in small steps. React shows a new state only when an act() call ends, and the
   * date reader starts, and a read leads to the next one, through such states.
   */
  async function runInSteps(ms: number) {
    for (let elapsed = 0; elapsed < ms; elapsed += 100) await run(100);
  }

  const TODAY = '2026-12-14';
  const NO_DATE: TextLine[] = [{ text: 'KEEP REFRIGERATED', confidence: 90 }];

  /** A text reader that always returns `lines`, and the loader that hands it out. */
  function makeTextLoad(lines: TextLine[] = NO_DATE) {
    const reader: TextReader = {
      read: vi.fn(() => Promise.resolve(lines)),
      close: vi.fn(() => Promise.resolve()),
    };
    return vi.fn(() => Promise.resolve(reader));
  }

  function dates(
    overrides: Partial<NonNullable<ComponentProps<typeof CameraReader>['dates']>> = {},
  ) {
    return { active: true, today: TODAY, load: makeTextLoad(), onReading: vi.fn(), ...overrides };
  }

  it('asks for the printed date, and draws the aiming box, while reading dates', async () => {
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} dates={dates()} />);
    await run(FRAME);
    expect(screen.getByRole('status')).toHaveTextContent('Now show the printed date.');
    expect(screen.getByTestId('aim-box')).toBeInTheDocument();
  });

  it('says the date reader is getting ready until it has loaded', async () => {
    const load = vi.fn(() => new Promise<TextReader>(() => {}));
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} dates={dates({ load })} />);
    await run(FRAME);
    expect(screen.getByRole('status')).toHaveTextContent('Getting the date reader ready…');
  });

  it('suggests the light, a closer look or typing, when nothing has been read for a while', async () => {
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} dates={dates()} paused />);
    await runInSteps(SLOW_MS + 200);
    expect(screen.getByRole('status')).toHaveTextContent(
      'No date read yet. Try the light, move closer, or type it below.',
    );
  });

  it('says the date reader cannot be used when it fails to load', async () => {
    const load = vi.fn(() => Promise.reject(new Error('offline')));
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} dates={dates({ load })} />);
    await run(FRAME);
    expect(screen.getByRole('status')).toHaveTextContent(
      'The date reader cannot be used here. You can type the date below.',
    );
  });

  it('shows the barcode words and no aiming box when dates are not being read', async () => {
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} dates={dates({ active: false })} />);
    await run(FRAME);
    expect(screen.getByRole('status')).toHaveTextContent('Ready for the next barcode.');
    expect(screen.queryByTestId('aim-box')).not.toBeInTheDocument();
  });

  it('shows the barcode words and no aiming box when it was given no dates', async () => {
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} />);
    await run(FRAME);
    expect(screen.getByRole('status')).toHaveTextContent('Ready for the next barcode.');
    expect(screen.queryByTestId('aim-box')).not.toBeInTheDocument();
  });

  it('keeps the camera words when the camera itself cannot be used', async () => {
    getUserMedia.mockRejectedValue(new DOMException('No', 'NotAllowedError'));
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} dates={dates()} />);
    await run(FRAME);
    expect(screen.getByRole('status')).toHaveTextContent('The camera cannot be used here.');
    expect(screen.queryByTestId('aim-box')).not.toBeInTheDocument();
  });

  it('reports a date once two reads agree, and nothing about barcodes', async () => {
    const onReading = vi.fn();
    const onCode = vi.fn();
    const load = makeTextLoad([{ text: 'BEST BY JUN 2027', confidence: 96 }]);
    render(
      <CameraReader onCode={onCode} load={makeLoad()} dates={dates({ load, onReading })} paused />,
    );
    await runInSteps(1000);
    // This page keeps reading after an accepted date; a real one turns `active` off.
    expect(onReading).toHaveBeenCalled();
    expect(onReading.mock.calls[0]?.[0].candidates).toEqual([
      { kind: 'best_before', precision: 'month', normalizedDate: '2027-06' },
    ]);
    expect(onCode).not.toHaveBeenCalled();
  });

  it('stops the camera after 60 seconds with no date accepted, even while paused', async () => {
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} dates={dates()} paused />);
    await runInSteps(IDLE_STOP_MS + 200);
    expect(tracks[0]?.stop).toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('The camera stopped to save battery.');
  });

  it('draws the aiming box over the part of the picture that is read', async () => {
    // A 720x1280 picture shown 400x300 with the picture cropped (see aimOverlay's own tests).
    vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(720);
    vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(1280);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
    render(<CameraReader onCode={vi.fn()} load={makeLoad()} dates={dates()} />);
    await run(FRAME);
    const box = screen.getByTestId('aim-box');
    expect(parseFloat(box.style.left)).toBeCloseTo(10);
    expect(parseFloat(box.style.width)).toBeCloseTo(80);
    expect(parseFloat(box.style.top)).toBeCloseTo(20.4, 1);
    expect(parseFloat(box.style.height)).toBeCloseTo(59.3, 1);
  });
});
