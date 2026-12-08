// Runs before every file in the "web" test project (see vitest.config.ts).

import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => {
  cleanup();
  // Put back anything a test replaced, so one test's fake fetch or clock never leaks into the next.
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
