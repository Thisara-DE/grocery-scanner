// Reads the printed text off the part of the camera picture the person aims at the label, entirely
// on the phone: Tesseract (OCR compiled to WebAssembly) runs in a worker, and no picture is sent
// anywhere. What the text means is decided by readLabelDate (labelDate.ts); this file only reads it.

export interface TextLine {
  text: string;
  /** 0 to 100 */
  confidence: number;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The aiming box: the centred part of the picture that is read, as a share of its width and height. */
export const AIM_WIDTH = 0.8;
export const AIM_HEIGHT = 0.25;

/** The centred part of the picture that is read, in whole pixels. */
export function aimBox(videoWidth: number, videoHeight: number): Box {
  const width = Math.floor(videoWidth * AIM_WIDTH);
  const height = Math.floor(videoHeight * AIM_HEIGHT);
  return {
    left: Math.floor((videoWidth - width) / 2),
    top: Math.floor((videoHeight - height) / 2),
    width,
    height,
  };
}

/**
 * Where to draw the aiming box on a picture shown with `object-fit: cover` (the camera view), as
 * percentages of the view, so it covers the same pixels aimBox reads. `cover` scales the picture
 * until it fills the view and crops the rest, so the box is not always 80% by 25% of the view.
 * Where the read part reaches past the edge of the view, the box stops at the edge.
 */
export function aimOverlay(
  picture: { width: number; height: number },
  view: { width: number; height: number },
): Box {
  const scale = Math.max(view.width / picture.width, view.height / picture.height);
  const read = aimBox(picture.width, picture.height);
  // The picture is centred in the view, so its overflow is cut equally on both sides.
  const offsetX = (view.width - picture.width * scale) / 2;
  const offsetY = (view.height - picture.height * scale) / 2;
  const clamp = (value: number) => Math.min(100, Math.max(0, value));

  const left = clamp(((offsetX + read.left * scale) / view.width) * 100);
  const top = clamp(((offsetY + read.top * scale) / view.height) * 100);
  const right = clamp(((offsetX + (read.left + read.width) * scale) / view.width) * 100);
  const bottom = clamp(((offsetY + (read.top + read.height) * scale) / view.height) * 100);
  return { left, top, width: right - left, height: bottom - top };
}

export interface TextReader {
  /** The lines of text inside the aiming box of the current frame; empty when there are none. */
  read(video: HTMLVideoElement): Promise<TextLine[]>;
  close(): Promise<void>;
}

declare global {
  /** Test seam, see loadTextReader. `var` is the only way to declare a global in TypeScript. */
  var __textReaderForTests: TextReader | undefined;
}

// The reader's files are the app's own copies, served from here (see the `text-reader-files` plugin
// in vite.config.ts). Without these paths the library would fetch its worker, WebAssembly and
// language data from a CDN: a third-party request on every use.
const FILES = '/ocr';

/**
 * Loads the text reader. The library is an import on demand, so its code (and the worker, the
 * WebAssembly and the language data it then fetches) is downloaded only when a screen reads dates.
 */
export async function loadTextReader(): Promise<TextReader> {
  // The end-to-end tests have no real label to read. They put a fake reader here before the page
  // opens (the barcode reader's fake is a browser global; this reader has none).
  if (globalThis.__textReaderForTests !== undefined) return globalThis.__textReaderForTests;

  const { createWorker, OEM, PSM } = await import('tesseract.js');
  const worker = await createWorker(
    'eng',
    // Only the LSTM engine, which is the only one the copied core files (the `-lstm` builds) hold.
    OEM.LSTM_ONLY,
    {
      workerPath: `${FILES}/worker.min.js`,
      // A folder: the library picks the build this phone runs fastest (SIMD or not).
      corePath: FILES,
      langPath: FILES,
      // Run the worker straight from the file above, not from a blob made in the page.
      workerBlobURL: false,
    },
  );
  // Sparse text: find every piece of text wherever it is, with no assumption about columns or
  // paragraphs. A printed date is a short stamp on a busy label.
  await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });

  // One canvas, reused for every read. It is never attached to the page and never leaves this
  // function: the cropped picture is not kept, shown or sent anywhere.
  const canvas = document.createElement('canvas');

  return {
    async read(video) {
      const box = aimBox(video.videoWidth, video.videoHeight);
      // The video has no picture yet.
      if (box.width === 0 || box.height === 0) return [];

      canvas.width = box.width;
      canvas.height = box.height;
      const context = canvas.getContext('2d');
      if (context === null) throw new Error('No canvas');
      context.drawImage(
        video,
        box.left,
        box.top,
        box.width,
        box.height,
        0,
        0,
        box.width,
        box.height,
      );

      const { data } = await worker.recognize(canvas, {}, { blocks: true });
      const lines = (data.blocks ?? []).flatMap((block) =>
        block.paragraphs.flatMap((paragraph) => paragraph.lines),
      );
      return lines
        .map((line) => ({ text: line.text.trim(), confidence: line.confidence }))
        .filter((line) => line.text !== '');
    },
    async close() {
      await worker.terminate();
    },
  };
}
