import { afterEach, describe, expect, it } from 'vitest';
import { aimBox, loadTextReader, type TextReader } from './textReader';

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
