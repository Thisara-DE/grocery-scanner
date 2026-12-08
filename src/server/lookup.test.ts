import { describe, expect, it } from 'vitest';
import { notAttemptedLookup } from './lookup';

describe('notAttemptedLookup', () => {
  it('reads the barcode and reports that no lookup was attempted', async () => {
    const result = await notAttemptedLookup().lookup('036000291452', []);

    expect(result.status).toBe('not_attempted');
    expect(result.product).toBeNull();
    expect(result.suggestion).toBeNull();
    expect(result.reading.raw).toBe('036000291452');
    expect(result.reading.gtin14).toBe('00036000291452');
  });
});
