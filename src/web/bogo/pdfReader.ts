// Draws the pages of a PDF onto canvases, with pdf.js. This is the only file that imports
// pdfjs-dist, and it is loaded with import() (see useBogoUpload.ts), so the library is its own
// chunk that downloads only when someone uploads a PDF.

import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
// `?url` makes Vite copy the worker file and give its address. pdf.js runs the parsing and
// drawing in a worker thread, and needs to know where that file is.
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

export interface OpenPdf {
  pageCount: number;
  /** Page numbers start at 1. The canvas is sized so its long edge is `maxEdge` pixels. */
  renderPage(pageNumber: number, maxEdge: number): Promise<HTMLCanvasElement>;
  /** Frees the document and stops the worker. */
  close(): void;
}

export async function openPdf(data: ArrayBuffer): Promise<OpenPdf> {
  // pdf.js hands the bytes to its worker, so the caller's buffer is not usable afterwards.
  const task = getDocument({ data: new Uint8Array(data) });
  // A PDF that will not open (damaged, or with a password) must not leave its worker running.
  const pdf = await task.promise.catch(async (error: unknown) => {
    await task.destroy();
    throw error;
  });

  return {
    pageCount: pdf.numPages,
    async renderPage(pageNumber, maxEdge) {
      const page = await pdf.getPage(pageNumber);
      try {
        // A PDF page is measured in points (1/72 inch), so a letter page is only 792 long. Scaling
        // *up* to the long edge is what makes small print readable for Claude.
        const natural = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({
          scale: maxEdge / Math.max(natural.width, natural.height),
        });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        await page.render({ canvas, viewport }).promise;
        return canvas;
      } finally {
        page.cleanup();
      }
    },
    close() {
      void task.destroy();
    },
  };
}
