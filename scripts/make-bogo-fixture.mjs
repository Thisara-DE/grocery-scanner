// Writes e2e/fixtures/two-page-ad.pdf: a two-page PDF for the end-to-end tests of the BOGO upload.
// Run it again only to change the file:
//   node scripts/make-bogo-fixture.mjs
// The PDF is committed, so nobody needs to run this to run the tests. It is written by hand (no
// library, no fonts): the pages are just a filled rectangle each. The canned reader of the e2e
// servers ignores the picture and answers by page number, so the pages only have to be real,
// drawable pages that pdf.js can open. Nothing in it comes from an ad.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const output = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'e2e',
  'fixtures',
  'two-page-ad.pdf',
);

// US Letter, in points (1/72 inch). The colours differ so a rendered page 1 and page 2 can be told apart.
const PAGE = { width: 612, height: 792 };
const FILLS = ['0.2 0.5 0.8 rg', '0.8 0.4 0.2 rg'];

/** The numbered objects of the file, in order: 1 is the catalog and 2 the page list. */
function buildObjects() {
  const pageObjects = FILLS.map((_, index) => 3 + index * 2); // 3 and 5; their content is 4 and 6
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageObjects.map((number) => `${number} 0 R`).join(' ')}] /Count ${pageObjects.length} >>`,
  ];
  FILLS.forEach((fill, index) => {
    const content = `${fill} 56 56 ${PAGE.width - 112} ${PAGE.height - 112} re f`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Contents ${4 + index * 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  });
  return objects;
}

// Everything is ASCII, so a string's length is its byte length and the offsets below are exact.
let file = '%PDF-1.4\n';
const offsets = [];
buildObjects().forEach((body, index) => {
  offsets.push(file.length);
  file += `${index + 1} 0 obj\n${body}\nendobj\n`;
});

// The cross-reference table: where every object starts. Each line is exactly 20 bytes.
const xrefStart = file.length;
file += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
for (const offset of offsets) file += `${String(offset).padStart(10, '0')} 00000 n \n`;
file += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

mkdirSync(path.dirname(output), { recursive: true });
writeFileSync(output, file, 'latin1');
console.log(`Wrote ${output} (${file.length} bytes, ${FILLS.length} pages)`);
