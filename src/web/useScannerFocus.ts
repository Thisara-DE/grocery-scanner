// Keeps a barcode scanner's typing out of the buttons. A scanner types the digits and presses
// Enter. If a button holds focus (Confirm after a failed save, say) the digits would go nowhere
// and the Enter would press that button. So a printable key, or Enter, typed while focus is on
// a button, nothing, or a dropdown marked data-pass-scans, moves focus to the barcode field first. Enter on a button is also
// stopped from pressing it. Tab, Space and the arrow keys are left alone, so a keyboard user can
// still reach a button and press it with Space.

import { useEffect, type RefObject } from 'react';

// Input types that are buttons or switches, not places to type.
const NOT_TEXT_INPUT = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

/**
 * True for a field the person types into, where a key press means what it says. A dropdown
 * counts (its letters jump to an option), except one marked `data-pass-scans`: that one is
 * chosen right before a scan, so a key typed on it is a scan and belongs in the barcode field.
 */
function isTextEntry(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLSelectElement) return target.dataset.passScans === undefined;
  return target instanceof HTMLInputElement && !NOT_TEXT_INPUT.has(target.type);
}

export function useScannerFocus(barcodeInput: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      if (isTextEntry(event.target)) return;

      const isEnter = event.key === 'Enter';
      const isPrintable = event.key.length === 1 && event.key !== ' ';
      if (!isEnter && !isPrintable) return;
      // Enter on a link is how a keyboard user follows it; leave that alone.
      if (isEnter && event.target instanceof HTMLAnchorElement) return;

      // Stops the Enter from pressing the focused button (Space and clicks still work).
      if (isEnter && event.target instanceof HTMLButtonElement) event.preventDefault();
      barcodeInput.current?.focus();
    }

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [barcodeInput]);
}
