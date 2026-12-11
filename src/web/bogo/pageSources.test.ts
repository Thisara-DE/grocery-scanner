import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpenPdf } from './pdfReader';
import { pageSourcesFrom, UploadInputError } from './pageSources';

// The real encoder needs a canvas. Here it reports which picture it was given, so a test can see
// which page of which file a source stands for.
vi.mock('./pageImage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pageImage')>()),
  toJpeg: vi.fn((source: { tag?: string }, width: number, height: number) =>
    Promise.resolve(new Blob([`${source.tag ?? '?'} ${width}x${height}`])),
  ),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const pdfFile = (name = 'ad.pdf') => new File(['%PDF-1.7'], name, { type: 'application/pdf' });
const imageFile = (name: string) =>
  new File(['not really a picture'], name, { type: 'image/jpeg' });

/** A PDF of `pageCount` pages whose canvases are tagged `pdf:<page>`. */
function fakePdf(pageCount: number) {
  const renderPage = vi.fn((pageNumber: number) => {
    const canvas = document.createElement('canvas');
    Object.assign(canvas, { tag: `pdf:${pageNumber}` });
    return Promise.resolve(canvas);
  });
  const close = vi.fn();
  const pdf: OpenPdf = { pageCount, renderPage, close };
  return { pdf, renderPage, close, open: vi.fn(() => Promise.resolve(pdf)) };
}

const text = (blob: Blob) => blob.text();

describe('pageSourcesFrom', () => {
  it('turns a PDF of 21 pages into 21 sources, and renders nothing until asked', async () => {
    const { open, renderPage } = fakePdf(21);

    const sources = await pageSourcesFrom([pdfFile()], open);

    expect(sources.map((source) => source.label)).toEqual(
      Array.from({ length: 21 }, (_, index) => `Page ${index + 1}`),
    );
    expect(renderPage).not.toHaveBeenCalled();
  });

  it('renders a page only when its source is asked for the picture', async () => {
    const { open, renderPage } = fakePdf(3);
    const sources = await pageSourcesFrom([pdfFile()], open);

    const blob = await sources[1]?.toJpeg();

    expect(renderPage).toHaveBeenCalledTimes(1);
    expect(renderPage).toHaveBeenCalledWith(2, 2000);
    expect(blob).toBeDefined();
    expect(await text(blob as Blob)).toMatch(/^pdf:2 /);
  });

  it('keeps two images and a PDF in the order picked', async () => {
    const closeBitmap = vi.fn();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn((file: File) =>
        Promise.resolve({ tag: file.name, width: 4000, height: 3000, close: closeBitmap }),
      ),
    );
    const { open } = fakePdf(2);

    const sources = await pageSourcesFrom(
      [imageFile('a.jpg'), pdfFile(), imageFile('b.jpg')],
      open,
    );

    expect(sources.map((source) => source.label)).toEqual(['Page 1', 'Page 2', 'Page 3', 'Page 4']);
    const drawn = await Promise.all(sources.map(async (source) => text(await source.toJpeg())));
    // A 12-megapixel photo is asked for at 2000x1500, so it is scaled before it is drawn. A PDF
    // page arrives already sized (jsdom's blank canvas is 300x150).
    expect(drawn).toEqual(['a.jpg 2000x1500', 'pdf:1 300x150', 'pdf:2 300x150', 'b.jpg 2000x1500']);
    // Each decoded picture is let go once it has been drawn.
    expect(closeBitmap).toHaveBeenCalledTimes(2);
  });

  it('closes the PDF when its sources are released', async () => {
    const { open, close } = fakePdf(2);
    const sources = await pageSourcesFrom([pdfFile()], open);

    sources.forEach((source) => source.release?.());
    sources.forEach((source) => source.release?.());

    expect(close).toHaveBeenCalledTimes(1);
  });

  it('refuses a .docx as unsupported_file, before anything is opened', async () => {
    const { open } = fakePdf(3);
    const docx = new File(['PK'], 'list.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });

    const result = pageSourcesFrom([pdfFile(), docx], open);

    await expect(result).rejects.toBeInstanceOf(UploadInputError);
    await expect(result).rejects.toMatchObject({ code: 'unsupported_file' });
    expect(open).not.toHaveBeenCalled();
  });

  it('refuses a PDF that will not open as unreadable_file', async () => {
    const open = vi.fn(() => Promise.reject(new Error('Invalid PDF structure')));

    await expect(pageSourcesFrom([pdfFile()], open)).rejects.toMatchObject({
      code: 'unreadable_file',
    });
  });

  it('refuses a PDF with no pages as unreadable_file', async () => {
    const { open } = fakePdf(0);

    await expect(pageSourcesFrom([pdfFile()], open)).rejects.toMatchObject({
      code: 'unreadable_file',
    });
  });

  it('refuses 41 pages as too_many_pages, and lets the PDF go', async () => {
    const { open, close } = fakePdf(41);

    await expect(pageSourcesFrom([pdfFile()], open)).rejects.toMatchObject({
      code: 'too_many_pages',
    });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('refuses 41 screenshots as too_many_pages, and takes 40', async () => {
    const open = vi.fn();
    const images = (count: number) =>
      Array.from({ length: count }, (_, index) => imageFile(`shot-${index}.png`));

    await expect(pageSourcesFrom(images(41), open)).rejects.toMatchObject({
      code: 'too_many_pages',
    });
    await expect(pageSourcesFrom(images(40), open)).resolves.toHaveLength(40);
  });

  it('turns a picture the browser cannot decode into unreadable_file when it is asked for', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.reject(new Error('cannot decode'))),
    );
    const [source] = await pageSourcesFrom([imageFile('broken.jpg')], vi.fn());

    await expect(source?.toJpeg()).rejects.toMatchObject({ code: 'unreadable_file' });
  });
});
