import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Two projects so each test runs in the right environment:
// domain and server code run in plain Node, React code needs a fake browser (jsdom).
export default defineConfig({
  plugins: [react()],
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: ['src/domain/**/*.test.ts', 'src/server/**/*.test.ts', 'scripts/**/*.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'web',
          environment: 'jsdom',
          include: ['src/web/**/*.test.{ts,tsx}'],
          // Adds the jest-dom matchers and unmounts each test's components (Testing Library only
          // does that by itself when Vitest globals are on, and they are off here).
          setupFiles: ['src/web/test-setup.ts'],
        },
      },
    ],
  },
});
