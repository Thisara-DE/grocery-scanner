// Scanned text can hold characters that print as nothing: the GS1 group separator, a tab, a line
// break. Shown as they are, two different scans could look identical, so each control character
// is written out as `\xNN` (two upper-case hex digits). Everything else is left exactly as it is.
// The result is still plain text for the page to display; it is never stored or sent back.

/** U+0000 to U+001F and U+007F (DEL). Written as a function, not a regex, so the range is plain to read. */
function isControl(code: number): boolean {
  return code <= 0x1f || code === 0x7f;
}

export function visibleText(raw: string): string {
  // Array.from walks whole characters, so an emoji (two UTF-16 units) is never split.
  return Array.from(raw, (character) => {
    const code = character.charCodeAt(0);
    if (!isControl(code)) return character;
    return `\\x${code.toString(16).toUpperCase().padStart(2, '0')}`;
  }).join('');
}
