// Turns a picture into a JPEG small enough to send: at most 2000 pixels on the long edge and at
// most 2 MB (the server refuses more, see PAGE_LIMIT_BYTES in bogo-routes.ts). Pure sizing is
// apart from the canvas work so the sizing can be tested without a canvas.

const MAX_EDGE = 2000;
const MAX_BYTES = 2 * 1024 * 1024;
/** At each size the qualities are tried from the best down. */
const QUALITIES = [0.85, 0.7, 0.55];
/** When no quality is small enough, the picture is made 80% as big, and the qualities tried again. */
const SHRINK = 0.8;
/** 80% five times is a third of the size: a page that is still too heavy then is not a page. */
const MAX_SHRINKS = 5;

/** The size that makes the long edge at most maxEdge; never larger than the original. */
export function scaledSize(
  width: number,
  height: number,
  maxEdge: number = MAX_EDGE,
): { width: number; height: number } {
  const longEdge = Math.max(width, height);
  if (longEdge <= maxEdge) return { width, height };
  const scale = maxEdge / longEdge;
  // A very thin picture must not round down to nothing.
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function encode(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob === null ? reject(new Error('The browser could not make a JPEG')) : resolve(blob),
      'image/jpeg',
      quality,
    );
  });
}

/**
 * A JPEG of at most 2 MB: quality 0.85, then 0.7, then 0.55, then 80% of the size and again.
 * `width` and `height` are the size to draw at, so the caller scales *before* the canvas exists: a
 * 12-megapixel photo is never copied into a 12-megapixel canvas.
 */
export async function toJpeg(
  source: CanvasImageSource,
  width: number,
  height: number,
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  try {
    let drawWidth = width;
    let drawHeight = height;
    for (let shrinks = 0; shrinks <= MAX_SHRINKS; shrinks += 1) {
      // Setting the size also clears the canvas, so one canvas serves every size.
      canvas.width = drawWidth;
      canvas.height = drawHeight;
      const context = canvas.getContext('2d');
      if (context === null) throw new Error('The browser has no canvas to draw on');
      // A JPEG has no transparency: a transparent PNG would turn black without a white ground.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, drawWidth, drawHeight);
      context.drawImage(source, 0, 0, drawWidth, drawHeight);

      for (const quality of QUALITIES) {
        const blob = await encode(canvas, quality);
        if (blob.size <= MAX_BYTES) return blob;
      }
      drawWidth = Math.max(1, Math.round(drawWidth * SHRINK));
      drawHeight = Math.max(1, Math.round(drawHeight * SHRINK));
    }
    throw new Error('The page is too heavy to send');
  } finally {
    // Gives the pixels back at once; a canvas left alone holds them until the next collection.
    canvas.width = 0;
    canvas.height = 0;
  }
}
