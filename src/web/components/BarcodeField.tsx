// The field a barcode scanner types into. A scanner acts like a keyboard: it types the code and
// presses Enter. Enter here hands the exact text to `onScan` and empties the field, and the field
// keeps focus so the next scan lands in it. It is not inside a <form>, so Enter can do nothing else.

import { useId, useState, type Ref } from 'react';

interface Props {
  onScan: (raw: string) => void;
  /** Lets the page put the cursor back here after saving or clearing. */
  inputRef: Ref<HTMLInputElement>;
}

export function BarcodeField({ onScan, inputRef }: Props) {
  const [text, setText] = useState('');
  const inputId = useId();
  const hintId = useId();

  return (
    <div className="field">
      <label htmlFor={inputId}>Scan or type a barcode</label>
      <input
        id={inputId}
        aria-describedby={hintId}
        ref={inputRef}
        type="text"
        value={text}
        autoFocus
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        enterKeyHint="go"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          // Read the input itself, not the state: a scanner types faster than React re-renders.
          // The text is passed on exactly as typed (scanned text is data, never trimmed).
          const raw = event.currentTarget.value;
          if (raw.trim() === '') return;
          setText('');
          onScan(raw);
        }}
      />
      <span id={hintId} className="hint">
        Press Enter after typing a code. A scanner does this for you.
      </span>
    </div>
  );
}
