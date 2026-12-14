import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// The API server (Fastify) listens on PORT (3000 unless set) during development. Proxying `/api`
// lets the browser call same-origin URLs, so no CORS setup is needed. 127.0.0.1 and not
// "localhost": on some machines localhost means the IPv6 address, where the server is not listening.
const apiPort = process.env.PORT?.trim() || '3000';

// The development server bundles the app's packages into a cache and renames the new bundle into
// place. The project lives in a Dropbox folder, and Dropbox holds a freshly written folder open
// while it syncs it, so that rename failed with EBUSY and the page stayed blank. The cache is kept
// in the system temp folder instead, one per checkout (named after a hash of its path).
const projectRoot = import.meta.dirname;
const cacheDir = path.join(
  os.tmpdir(),
  `grocery-scanner-vite-${createHash('sha256').update(projectRoot).digest('hex').slice(0, 8)}`,
);

// The text reader (src/web/scan/textReader.ts) needs its worker, its WebAssembly core and its
// language data at fixed addresses under /ocr/: it picks the core by file name (SIMD or not), so
// Vite's hashed copies (`?url`, as the barcode library's .wasm gets) would not do. Only the LSTM
// builds of the core are copied (the reader uses the LSTM engine), not the three non-LSTM ones.
// Left to itself the library fetches all of them from a CDN, which the app must never do.
// File name under /ocr/ -> where it is in node_modules.
const OCR_FILES: Record<string, string> = {
  'worker.min.js': 'tesseract.js/dist/worker.min.js',
  'tesseract-core-lstm.wasm.js': 'tesseract.js-core/tesseract-core-lstm.wasm.js',
  'tesseract-core-simd-lstm.wasm.js': 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  'tesseract-core-relaxedsimd-lstm.wasm.js':
    'tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js',
  'eng.traineddata.gz': '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
};

// The library and its core are Apache-2.0, which asks that the licence travel with them, and the
// worker's own banner points to worker.min.js.LICENSE.txt by that name. These go beside the files
// above. File name under /ocr/ -> where it is in node_modules.
const OCR_LICENCE_FILES: Record<string, string> = {
  'tesseract.js-LICENSE.md': 'tesseract.js/LICENSE.md',
  'tesseract.js-core-LICENSE': 'tesseract.js-core/LICENSE',
  'worker.min.js.LICENSE.txt': 'tesseract.js/dist/worker.min.js.LICENSE.txt',
};

// The language data package ships no licence file, so this says what it is.
const ENG_DATA_NOTICE = `@tesseract.js-data/eng (eng.traineddata.gz)

The npm package is licensed MIT. The trained data in it comes from the Tesseract project's
tessdata_best, which is licensed Apache-2.0: https://github.com/tesseract-ocr/tessdata_best
`;

function textReaderFiles(): Plugin {
  const read = (name: string) =>
    readFileSync(path.join(projectRoot, 'node_modules', OCR_FILES[name]!));
  return {
    name: 'text-reader-files',
    // The development server serves them straight from node_modules.
    configureServer(server) {
      server.middlewares.use('/ocr', (request, response, next) => {
        const name = decodeURIComponent((request.url ?? '').split('?')[0]!.slice(1));
        if (!Object.hasOwn(OCR_FILES, name)) return next();
        // The worker and core are loaded with importScripts, which insists on a JavaScript type.
        response.setHeader(
          'content-type',
          name.endsWith('.js') ? 'text/javascript' : 'application/octet-stream',
        );
        response.end(read(name));
      });
    },
    // The build copies them under their own names (a missing file stops the build).
    generateBundle() {
      for (const name of Object.keys(OCR_FILES)) {
        this.emitFile({ type: 'asset', fileName: `ocr/${name}`, source: read(name) });
      }
      for (const [name, from] of Object.entries(OCR_LICENCE_FILES)) {
        const source = readFileSync(path.join(projectRoot, 'node_modules', from));
        this.emitFile({ type: 'asset', fileName: `ocr/${name}`, source });
      }
      this.emitFile({
        type: 'asset',
        fileName: 'ocr/eng-data-NOTICE.txt',
        source: ENG_DATA_NOTICE,
      });
    },
  };
}

export default defineConfig({
  cacheDir,
  plugins: [
    react(),
    textReaderFiles(),
    // Makes the app installable and keeps its own files available offline.
    VitePWA({
      // A new version of the app replaces the old one on the next visit, with no prompt.
      registerType: 'autoUpdate',
      manifest: {
        name: 'Pantry',
        short_name: 'Pantry',
        description: 'What is in the household pantry',
        display: 'standalone',
        start_url: '/',
        // Long-pressing the installed icon offers Use up straight away: the phone is already in
        // hand when a package is finished.
        shortcuts: [
          {
            name: 'Use up',
            short_name: 'Use up',
            url: '/use',
            icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
          },
        ],
        // The manifest holds one colour each, so these are the light theme's. Once the page is
        // open, the theme-color tags in index.html take over and follow the device's setting.
        theme_color: '#f6f7f9',
        background_color: '#f6f7f9',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // Only page loads are answered from the cache; /api addresses always go to the server.
        // So does /auth/: an installed app must let "Sign in with Google" (/auth/google) reach
        // the server, which redirects to Google, instead of answering with the cached page.
        // There is no runtime caching either, so an API response is never stored.
        navigateFallbackDenylist: [/^\/api\//, /^\/auth\//],
        // The PDF reader (pdf.js and its worker, over 1.5 MB together) is only wanted when someone
        // uploads a weekly ad, on a phone or computer with a connection. Leaving it out keeps it
        // from being downloaded with every install and update of the app. Its names are the
        // chunk's (src/web/bogo/pdfReader.ts) and the worker file's, whatever hash follows.
        // The same goes for the barcode library (src/web/scan/detector.ts): its code, the tiny
        // module that holds its .wasm address, and the ~1 MB .wasm. Only a phone whose browser
        // has no barcode reader of its own ever downloads them.
        // The text reader is the same: its library is its own chunk (named "tesseract" by
        // manualChunks below; textReader.ts itself is small and stays in the main chunk), and the
        // worker, the three ~3.9 MB cores, the ~3 MB language data and the licence notices that
        // textReaderFiles copies to /ocr/ are not chunks at all. Only a screen that reads label
        // dates ever downloads them.
        globIgnores: [
          '**/pdfReader-*.js',
          '**/pdf.worker.min-*.mjs',
          '**/ponyfill-*.js',
          '**/zxing_reader-*.js',
          '**/zxing_reader-*.wasm',
          '**/tesseract-*.js',
          '**/ocr/**',
        ],
      },
    }),
  ],
  build: {
    outDir: 'dist/web',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // The text reader library's chunk would otherwise be named "src", after its entry file,
        // and so could not be told apart for globIgnores above.
        manualChunks: (id) =>
          id.includes('/node_modules/tesseract.js/') ? 'tesseract' : undefined,
      },
    },
  },
  server: {
    proxy: {
      '/api': `http://127.0.0.1:${apiPort}`,
    },
  },
});
