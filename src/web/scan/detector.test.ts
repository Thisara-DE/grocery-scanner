import { afterEach, describe, expect, it, vi } from 'vitest';
import { asPrinted, loadDetector } from './detector';

// The real library would try to fetch its .wasm, which jsdom cannot do. Only what the library does
// with the app's settings is under test here, so its module is replaced by one that records them.
const { prepareZXingModule } = vi.hoisted(() => ({
  prepareZXingModule: vi.fn((): Promise<unknown> => Promise.resolve({})),
}));
vi.mock('barcode-detector/ponyfill', () => ({
  BarcodeDetector: class {},
  prepareZXingModule,
}));

describe('asPrinted', () => {
  it('turns the library 13-digit form of a UPC-A back into the 12 digits on the package', () => {
    expect(asPrinted('0036000291452', 'ean_13')).toBe('036000291452');
  });

  it('leaves a real EAN-13 alone', () => {
    expect(asPrinted('5012345678900', 'ean_13')).toBe('5012345678900');
  });

  it('leaves a UPC-A, UPC-E and EAN-8 alone', () => {
    expect(asPrinted('036000291452', 'upc_a')).toBe('036000291452');
    expect(asPrinted('01234565', 'upc_e')).toBe('01234565');
    expect(asPrinted('96385074', 'ean_8')).toBe('96385074');
  });
});

/** A stand-in for the browser's own BarcodeDetector, which reports the formats it was given. */
function stubBuiltIn(supported: string[], reads: { rawValue: string; format: string }[] = []) {
  class FakeBarcodeDetector {
    static getSupportedFormats = () => Promise.resolve(supported);
    detect = vi.fn(() => Promise.resolve(reads));
  }
  vi.stubGlobal('BarcodeDetector', FakeBarcodeDetector);
}

const ALL_FOUR = ['upc_a', 'upc_e', 'ean_13', 'ean_8'];

describe('loadDetector', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses the browser reader when it supports all four retail formats', async () => {
    stubBuiltIn([...ALL_FOUR, 'qr_code']);
    expect((await loadDetector()).profile).toBe('camera_builtin');
  });

  it('uses the library when the browser has no reader', async () => {
    expect((await loadDetector()).profile).toBe('camera_library');
  });

  it('uses the library when the browser reader lacks one of the formats', async () => {
    stubBuiltIn(['upc_a', 'ean_13', 'ean_8']);
    expect((await loadDetector()).profile).toBe('camera_library');
  });

  it('uses the library when asked to, even if the browser reader is complete', async () => {
    stubBuiltIn(ALL_FOUR);
    expect((await loadDetector({ forceLibrary: true })).profile).toBe('camera_library');
  });

  it('returns the first barcode as printed, or null when there is none', async () => {
    stubBuiltIn(ALL_FOUR, [
      { rawValue: '0036000291452', format: 'ean_13' },
      { rawValue: '96385074', format: 'ean_8' },
    ]);
    const detector = await loadDetector();
    const video = document.createElement('video');
    expect(await detector.detect(video)).toBe('036000291452');

    stubBuiltIn(ALL_FOUR, []);
    expect(await (await loadDetector()).detect(video)).toBeNull();
  });
});

describe('loadDetector, the library module', () => {
  it('asks for its .wasm from the app, and waits for it', async () => {
    await loadDetector({ forceLibrary: true });
    expect(prepareZXingModule).toHaveBeenCalledWith(
      expect.objectContaining({ fireImmediately: true, overrides: expect.any(Object) }),
    );
  });

  it('fails when the .wasm cannot be loaded, so the camera can say it is unusable', async () => {
    prepareZXingModule.mockRejectedValueOnce(new Error('could not fetch the wasm'));
    await expect(loadDetector({ forceLibrary: true })).rejects.toThrow('could not fetch the wasm');
  });
});
