import { afterEach, describe, expect, it, vi } from 'vitest';
import { scaledSize, toJpeg } from './pageImage';

describe('scaledSize', () => {
  it('brings a 4000x3000 photo to 2000x1500', () => {
    expect(scaledSize(4000, 3000)).toEqual({ width: 2000, height: 1500 });
  });

  it('keeps the long edge at the limit when the picture is tall', () => {
    expect(scaledSize(3000, 4000)).toEqual({ width: 1500, height: 2000 });
  });

  it('leaves a picture that is already small enough as it is', () => {
    expect(scaledSize(1500, 1571)).toEqual({ width: 1500, height: 1571 });
  });

  it('never makes a picture larger, and a 1x1 image stays 1x1', () => {
    expect(scaledSize(1, 1)).toEqual({ width: 1, height: 1 });
  });

  it('keeps the short edge at 1 pixel or more', () => {
    expect(scaledSize(10_000, 1)).toEqual({ width: 2000, height: 1 });
  });

  it('takes another limit when asked', () => {
    expect(scaledSize(400, 200, 100)).toEqual({ width: 100, height: 50 });
  });
});

/**
 * jsdom has no canvas, so the two methods toJpeg uses are replaced. The fake JPEG weighs
 * pixels x quality x 1.5 bytes: big pictures are too heavy at a high quality and fit at a low one.
 */
function fakeCanvas() {
  const encodes: Array<{ width: number; height: number; quality: number }> = [];
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
    fillRect: vi.fn(),
    fillStyle: '',
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
    _type?: string,
    quality?: number,
  ) {
    const q = quality ?? 1;
    encodes.push({ width: this.width, height: this.height, quality: q });
    callback(new Blob([new Uint8Array(Math.round(this.width * this.height * q * 1.5))]));
  });
  return { encodes, drawImage };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('toJpeg', () => {
  const source = {} as CanvasImageSource;

  it('keeps the first try when it is already under 2 MB', async () => {
    const { encodes, drawImage } = fakeCanvas();
    const blob = await toJpeg(source, 800, 600);

    expect(encodes).toEqual([{ width: 800, height: 600, quality: 0.85 }]);
    expect(blob.size).toBeLessThanOrEqual(2 * 1024 * 1024);
    // The picture is drawn straight into a canvas of the final size, never into a full-size one.
    expect(drawImage).toHaveBeenCalledWith(source, 0, 0, 800, 600);
  });

  it('lowers the quality, then the size, until the blob is at most 2 MB', async () => {
    const { encodes } = fakeCanvas();
    const blob = await toJpeg(source, 2000, 1500);

    expect(encodes).toEqual([
      { width: 2000, height: 1500, quality: 0.85 },
      { width: 2000, height: 1500, quality: 0.7 },
      { width: 2000, height: 1500, quality: 0.55 },
      // 80% of the size, then the qualities again from the top.
      { width: 1600, height: 1200, quality: 0.85 },
      { width: 1600, height: 1200, quality: 0.7 },
    ]);
    expect(blob.size).toBeLessThanOrEqual(2 * 1024 * 1024);
  });

  it('gives up with an error when no size is small enough', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      fillRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) =>
      callback(new Blob([new Uint8Array(3 * 1024 * 1024)])),
    );

    await expect(toJpeg(source, 100, 100)).rejects.toThrow();
  });

  it('rejects when the browser cannot encode', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      fillRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) =>
      callback(null),
    );

    await expect(toJpeg(source, 100, 100)).rejects.toThrow();
  });
});
