import { describe, expect, it } from 'vitest';
import { parseRelease } from './release';

const SHA = '3eaeeea4f1b2c3d4e5f60718293a4b5c6d7e8f90';

describe('parseRelease', () => {
  it('reads a full commit hash, ignoring the newline a shell adds', () => {
    expect(parseRelease(`${SHA}\n`)).toBe(SHA);
  });

  it('is null when there is no release file (local development)', () => {
    expect(parseRelease(null)).toBeNull();
  });

  it('is null for an empty file', () => {
    expect(parseRelease('  \n')).toBeNull();
  });

  it('is null for anything that is not a 40-character commit hash', () => {
    expect(parseRelease('3eaeeea')).toBeNull();
    expect(parseRelease(`${SHA}x`)).toBeNull();
    expect(parseRelease('<script>alert(1)</script>')).toBeNull();
  });
});
