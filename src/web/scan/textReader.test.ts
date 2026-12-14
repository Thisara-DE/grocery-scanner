import { afterEach, describe, expect, it } from 'vitest';
import { aimBox, aimOverlay, loadTextReader, type TextReader } from './textReader';

describe('aimBox', () => {
  it('is the centred 80% by 25% of the picture, in whole pixels', () => {
    expect(aimBox(1920, 1080)).toEqual({ left: 192, top: 405, width: 1536, height: 270 });
  });

  it('rounds down to whole pixels', () => {
    // 80% of 101 is 80.8 and 25% of 99 is 24.75.
    expect(aimBox(101, 99)).toEqual({ left: 10, top: 37, width: 80, height: 24 });
  });

  it('is empty while the video has no picture yet', () => {
    expect(aimBox(0, 0)).toEqual({ left: 0, top: 0, width: 0, height: 0 });
  });
});

describe('aimOverlay', () => {
  it('is the same 80% by 25% when the picture and the screen have one shape', () => {
    expect(aimOverlay({ width: 640, height: 480 }, { width: 320, height: 240 })).toEqual({
      left: 10,
      top: 37.5,
      width: 80,
      height: 25,
    });
  });

  it('follows a picture that is cropped at the top and bottom (a tall picture)', () => {
    // 720x1280 shown 400x300 with object-fit: cover is scaled to the width, and only the middle
    // 300 of its 711 pixels of height shows.
    const rect = aimOverlay({ width: 720, height: 1280 }, { width: 400, height: 300 });
    expect(rect.left).toBeCloseTo(10);
    expect(rect.width).toBeCloseTo(80);
    expect(rect.top).toBeCloseTo(20.4, 1);
    expect(rect.height).toBeCloseTo(59.3, 1);
  });

  it('follows a picture that is cropped at the sides, and stops at the edge of the screen', () => {
    // 1280x720 shown 400x300: scaled to the height, so the aiming box is wider than the screen.
    expect(aimOverlay({ width: 1280, height: 720 }, { width: 400, height: 300 })).toEqual({
      left: 0,
      top: 37.5,
      width: 100,
      height: 25,
    });
  });
});

describe('loadTextReader', () => {
  afterEach(() => {
    delete globalThis.__textReaderForTests;
  });

  it('returns the reader a test has put in place, without loading the real one', async () => {
    const fake: TextReader = { read: () => Promise.resolve([]), close: () => Promise.resolve() };
    globalThis.__textReaderForTests = fake;
    await expect(loadTextReader()).resolves.toBe(fake);
  });
});
