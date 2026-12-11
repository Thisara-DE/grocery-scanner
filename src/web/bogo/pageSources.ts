// Turns the files someone picked into the pages of the ad, in order, without drawing any of
// them yet. A page is drawn only when its turn to be sent comes (see useBogoUpload.ts), so one
// canvas at a time is held for each page in flight, not forty.

import { BOGO_LIMITS } from '../../domain/bogo';
import { scaledSize, toJpeg } from './pageImage';
import type { OpenPdf } from './pdfReader';

/** The page picture is at most this many pixels on its long edge. */
const MAX_EDGE = 2000;

export interface PageSource {
  /** "Page 3": the number the server knows the page by. */
  label: string;
  /** Draws the page and encodes it. Rejects with an UploadInputError for a picture that will not open. */
  toJpeg(): Promise<Blob>;
  /** Lets go of what the page shares with its file (a PDF stays open for its pages). Safe to call twice. */
  release?(): void;
}

export class UploadInputError extends Error {
  constructor(readonly code: 'unsupported_file' | 'unreadable_file' | 'too_many_pages') {
    super(code);
    this.name = 'UploadInputError';
  }
}

const isPdf = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
const isImage = (file: File) => file.type.startsWith('image/');

/** A picture decoded and ready to draw, and the call that lets its memory go. */
interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  release(): void;
}

/** Decodes a picture the way that holds the least memory the browser offers. */
async function decode(file: File): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => bitmap.close(),
    };
  }

  // Older browsers: an <img> on an object URL, which must be revoked when done.
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      release: () => URL.revokeObjectURL(url),
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function imageSource(file: File, label: string): PageSource {
  return {
    label,
    async toJpeg() {
      let decoded: Decoded;
      try {
        decoded = await decode(file);
      } catch {
        throw new UploadInputError('unreadable_file');
      }
      try {
        // The size is worked out first and the canvas made at it: a 12-megapixel photo is
        // scaled while it is drawn, never copied whole.
        const size = scaledSize(decoded.width, decoded.height, MAX_EDGE);
        return await toJpeg(decoded.source, size.width, size.height);
      } finally {
        decoded.release();
      }
    },
  };
}

function pdfPageSource(
  pdf: OpenPdf,
  pageNumber: number,
  label: string,
  release: () => void,
): PageSource {
  return {
    label,
    async toJpeg() {
      const canvas = await pdf.renderPage(pageNumber, MAX_EDGE);
      try {
        return await toJpeg(canvas, canvas.width, canvas.height);
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    },
    release,
  };
}

/**
 * The checks that need no reading of the files: every file is a PDF or a picture, and there are
 * not more files than pages allowed (each file is at least one page). Throws an UploadInputError.
 */
export function checkFiles(files: readonly File[]): void {
  if (files.some((file) => !isPdf(file) && !isImage(file))) {
    throw new UploadInputError('unsupported_file');
  }
  if (files.length > BOGO_LIMITS.pagesPerReading) throw new UploadInputError('too_many_pages');
}

/** PDFs become their pages; images are kept in the order picked. Nothing is rendered yet. */
export async function pageSourcesFrom(
  files: readonly File[],
  open: (data: ArrayBuffer) => Promise<OpenPdf>,
): Promise<PageSource[]> {
  // Refuse a file that is neither before opening any of the others.
  checkFiles(files);

  const sources: PageSource[] = [];
  const opened: OpenPdf[] = [];
  try {
    for (const file of files) {
      if (isPdf(file)) {
        let pdf: OpenPdf;
        try {
          pdf = await open(await file.arrayBuffer());
        } catch {
          throw new UploadInputError('unreadable_file');
        }
        opened.push(pdf);
        if (pdf.pageCount < 1) throw new UploadInputError('unreadable_file');
        if (sources.length + pdf.pageCount > BOGO_LIMITS.pagesPerReading) {
          throw new UploadInputError('too_many_pages');
        }
        let closed = false;
        const release = () => {
          if (!closed) pdf.close();
          closed = true;
        };
        for (let pageNumber = 1; pageNumber <= pdf.pageCount; pageNumber += 1) {
          sources.push(pdfPageSource(pdf, pageNumber, `Page ${sources.length + 1}`, release));
        }
      } else {
        if (sources.length + 1 > BOGO_LIMITS.pagesPerReading) {
          throw new UploadInputError('too_many_pages');
        }
        sources.push(imageSource(file, `Page ${sources.length + 1}`));
      }
    }
  } catch (error) {
    // Nothing will use the PDFs opened so far: let them go.
    opened.forEach((pdf) => pdf.close());
    throw error;
  }
  return sources;
}
