// Draws the three placeholder app icons into public/icons/. Run it again only to change the look:
//   node scripts/make-icons.mjs
// The PNGs are committed, so nobody needs to run this to build the app. It writes the PNG format
// by hand with only Node's built-in zlib, so there is no image library to install.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const BLUE = [11, 95, 165]; // the app's accent colour
const WHITE = [255, 255, 255];
const SUPERSAMPLES = 4; // 4 x 4 samples per pixel, so the circle edges are smooth

/** One PNG chunk: length, type, data, then a checksum of type + data. */
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

/** A PNG file from raw RGB pixels (3 bytes each, row by row). */
function encodePng(size, rgb) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); // width
  header.writeUInt32BE(size, 4); // height
  header[8] = 8; // 8 bits per channel
  header[9] = 2; // colour type 2: RGB
  // Compression, filter and interlace stay 0 (deflate, no row filter, not interlaced).

  // Every row starts with a filter byte; 0 means "unfiltered".
  const rows = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 3 + 1);
    rows[rowStart] = 0;
    rgb.copy(rows, rowStart + 1, y * size * 3, (y + 1) * size * 3);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * A blue square with a white ring in the middle. `ringRadius` is a share of the icon's width.
 * A maskable icon gets a smaller ring: phones crop it to a circle, so the middle 80% must
 * hold everything that matters.
 */
function drawIcon(size, ringRadius) {
  const center = size / 2;
  const outer = ringRadius * size;
  const inner = outer * 0.6;
  const rgb = Buffer.alloc(size * size * 3);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let whiteSamples = 0;
      for (let sy = 0; sy < SUPERSAMPLES; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLES; sx += 1) {
          const dx = x + (sx + 0.5) / SUPERSAMPLES - center;
          const dy = y + (sy + 0.5) / SUPERSAMPLES - center;
          const distance = Math.hypot(dx, dy);
          if (distance <= outer && distance >= inner) whiteSamples += 1;
        }
      }
      const share = whiteSamples / (SUPERSAMPLES * SUPERSAMPLES);
      for (let channel = 0; channel < 3; channel += 1) {
        rgb[(y * size + x) * 3 + channel] = Math.round(
          BLUE[channel] * (1 - share) + WHITE[channel] * share,
        );
      }
    }
  }
  return encodePng(size, rgb);
}

const outputFolder = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'public',
  'icons',
);
mkdirSync(outputFolder, { recursive: true });

const icons = [
  { file: 'icon-192.png', size: 192, ringRadius: 0.32 },
  { file: 'icon-512.png', size: 512, ringRadius: 0.32 },
  { file: 'icon-maskable-512.png', size: 512, ringRadius: 0.28 },
];
for (const { file, size, ringRadius } of icons) {
  writeFileSync(path.join(outputFolder, file), drawIcon(size, ringRadius));
  console.log(`Wrote public/icons/${file}`);
}
