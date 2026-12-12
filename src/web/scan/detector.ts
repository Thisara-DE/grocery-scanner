// Reads one barcode from a video frame. Chrome on Android has a barcode reader built in; Safari and
// Firefox do not, so there the `barcode-detector` library (a copy of the same browser API built on
// ZXing, in WebAssembly) stands in. The two are told apart by `profile`, so a scan can be traced
// back to the reader that produced it.

import type { BarcodeFormat } from 'barcode-detector/ponyfill';
import type { ScanProfile } from '../../domain/commands';

export interface Detector {
  profile: Extract<ScanProfile, 'camera_builtin' | 'camera_library'>;
  /** The first barcode in the current frame as printed on the package, or null if there is none. */
  detect(video: HTMLVideoElement): Promise<string | null>;
}

/** Only retail product codes; reading other kinds would be slower and could never match a product. */
const FORMATS: BarcodeFormat[] = ['upc_a', 'upc_e', 'ean_13', 'ean_8'];

/** The part of the browser's BarcodeDetector (and the library's copy of it) that is used here. */
interface BarcodeReader {
  detect(video: HTMLVideoElement): Promise<{ rawValue: string; format: string }[]>;
}
interface BarcodeReaderClass {
  new (options: { formats: string[] }): BarcodeReader;
  getSupportedFormats(): Promise<readonly string[]>;
}

/**
 * The library reports a 12-digit UPC-A as a 13-digit `ean_13` with a leading zero. The package
 * (and the pantry, and the browser's own reader) show the 12 digits, so the zero is dropped. A
 * real EAN-13 never changes: its first digit is not part of a 12-digit code.
 */
export function asPrinted(value: string, format: string): string {
  return format === 'ean_13' && /^0\d{12}$/.test(value) ? value.slice(1) : value;
}

function wrap(profile: Detector['profile'], reader: BarcodeReader): Detector {
  return {
    profile,
    async detect(video) {
      const [first] = await reader.detect(video);
      return first === undefined ? null : asPrinted(first.rawValue, first.format);
    },
  };
}

/** The browser's own reader, if it has one that reads all four formats. */
async function builtIn(): Promise<Detector | null> {
  const Reader = (globalThis as { BarcodeDetector?: BarcodeReaderClass }).BarcodeDetector;
  if (Reader === undefined) return null;
  // A browser reader can exist and still lack formats (it depends on the phone's own software).
  const supported = await Reader.getSupportedFormats().catch((): readonly string[] => []);
  if (!FORMATS.every((format) => supported.includes(format))) return null;
  return wrap('camera_builtin', new Reader({ formats: FORMATS }));
}

async function fromLibrary(): Promise<Detector> {
  // Both are imports on demand, so the library and its WebAssembly file are downloaded only on a
  // phone that needs them. `?url` makes Vite copy the .wasm into the build and give its address:
  // the library would otherwise fetch it from a CDN. The file comes from `zxing-wasm`, the package
  // the library is built on, so it is always the version the library expects.
  const [{ BarcodeDetector, prepareZXingModule }, { default: wasmUrl }] = await Promise.all([
    import('barcode-detector/ponyfill'),
    import('zxing-wasm/reader/zxing_reader.wasm?url'),
  ]);
  // The library would otherwise fetch the .wasm on the first frame, where a failure (offline, a
  // bad connection) could only be seen as a camera that never reads anything. Waiting for it here
  // makes the failure reject loadDetector, which the reader shows as "cannot be used here".
  await prepareZXingModule({
    overrides: {
      locateFile: (path, prefix) => (path.endsWith('.wasm') ? wasmUrl : prefix + path),
    },
    fireImmediately: true,
  });
  return wrap('camera_library', new BarcodeDetector({ formats: FORMATS }));
}

/**
 * Picks the reader. `forceLibrary` skips the browser's own, to test the library on a phone that
 * has both (`?reader=library`).
 */
export async function loadDetector(options: { forceLibrary?: boolean } = {}): Promise<Detector> {
  if (options.forceLibrary !== true) {
    const own = await builtIn();
    if (own !== null) return own;
  }
  return fromLibrary();
}
