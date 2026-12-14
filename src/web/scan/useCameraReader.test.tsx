import { act, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Detector } from './detector';
import { useCameraReader } from './useCameraReader';

// Only what the component CameraReader.test.tsx does not reach: the hook's own `idleStop`.

const detector: Detector = { profile: 'camera_builtin', detect: () => Promise.resolve(null) };
const load = vi.fn(() => Promise.resolve(detector));

let tracks: { stop: ReturnType<typeof vi.fn> }[];

function makeStream() {
  const track = { stop: vi.fn(), getCapabilities: () => ({}) };
  tracks.push(track);
  return { getTracks: () => [track], getVideoTracks: () => [track] };
}

/** What the page can do with the hook, handed out for the test to call. */
let camera: Pick<ReturnType<typeof useCameraReader>, 'idleStop' | 'start'>;

function Harness() {
  const { videoRef, status, idleStop, start } = useCameraReader({
    onCode: vi.fn(),
    paused: false,
    load,
    forceLibrary: false,
  });
  useEffect(() => {
    camera = { idleStop, start };
  });
  return (
    <>
      <video ref={videoRef} />
      <p role="status">{status}</p>
    </>
  );
}

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  tracks = [];
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(() => Promise.resolve(makeStream())) },
  });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'mediaDevices');
  vi.restoreAllMocks();
});

describe('useCameraReader idleStop', () => {
  it('stops every track and shows idle_stopped', async () => {
    render(<Harness />);
    await settle();
    expect(screen.getByRole('status')).toHaveTextContent('ready');

    act(() => camera.idleStop());

    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.stop).toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('idle_stopped');
  });

  it('is brought back by start, with a new camera', async () => {
    render(<Harness />);
    await settle();
    act(() => camera.idleStop());

    act(() => camera.start());
    await settle();

    expect(tracks).toHaveLength(2);
    expect(screen.getByRole('status')).toHaveTextContent('ready');
  });
});
