import { describe, expect, it } from 'vitest';
import { visibleText } from './visibleText';

describe('visibleText', () => {
  it('shows the GS1 group separator as \\x1D', () => {
    expect(visibleText('0112345678901231\x1d21ABC')).toBe('0112345678901231\\x1D21ABC');
  });

  it('shows a tab, line breaks, NUL and DEL as two-digit upper-case hex', () => {
    expect(visibleText('a\tb')).toBe('a\\x09b');
    expect(visibleText('a\r\nb')).toBe('a\\x0D\\x0Ab');
    expect(visibleText('\x00')).toBe('\\x00');
    expect(visibleText('a\x7fb')).toBe('a\\x7Fb');
  });

  it('covers the whole range U+0000 to U+001F', () => {
    for (let code = 0; code <= 0x1f; code += 1) {
      const hex = code.toString(16).toUpperCase().padStart(2, '0');
      expect(visibleText(String.fromCharCode(code))).toBe(`\\x${hex}`);
    }
  });

  it('leaves plain text, URLs, markup and spaces exactly as they are', () => {
    for (const text of [
      '036000291452',
      'https://example.com/p?x=1',
      '<script>alert(1)</script>',
      ' a b ',
    ]) {
      expect(visibleText(text)).toBe(text);
    }
  });

  it('leaves other characters alone, including the ones just past the control range', () => {
    expect(visibleText('café \u0080 \u009f \u{1f600}')).toBe('café \u0080 \u009f \u{1f600}');
  });

  it('returns an empty string for an empty string', () => {
    expect(visibleText('')).toBe('');
  });
});
