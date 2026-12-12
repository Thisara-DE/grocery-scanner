import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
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

export default defineConfig({
  cacheDir,
  plugins: [
    react(),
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
        globIgnores: [
          '**/pdfReader-*.js',
          '**/pdf.worker.min-*.mjs',
          '**/ponyfill-*.js',
          '**/zxing_reader-*.js',
          '**/zxing_reader-*.wasm',
        ],
      },
    }),
  ],
  build: {
    outDir: 'dist/web',
    emptyOutDir: true,
  },
  server: {
    proxy: {
      '/api': `http://127.0.0.1:${apiPort}`,
    },
  },
});
