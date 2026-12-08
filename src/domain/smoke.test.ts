import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('schema.json', () => {
  it('parses and has exactly the expected sheets', () => {
    const schema = JSON.parse(readFileSync('schema.json', 'utf8')) as Record<string, unknown>;

    expect(Object.keys(schema)).toEqual([
      'Products',
      'Stock',
      'Dates',
      'Movements',
      'Scans',
      'Attributes',
      'Operations',
      'Settings',
    ]);
  });
});
