// The "Type" part of the stock page: pick one of the household's types, type a new one, or hand
// the product back to Claude. It only draws the choices; saving (and its rules) is in
// useStockActions. It is not inside a <form>, so Enter in the New type field cannot save.

import { useId, useState, type ReactNode } from 'react';
import { NOT_SORTED, canonicalCategory, categoryKey } from '../../domain/categories';
import { TextField } from './TextField';

interface Props {
  /** The product's type now; NOT_SORTED ('') when it has none. */
  current: string;
  /** The types to choose from. The current type is added when it is missing (a person's own). */
  known: string[];
  canSortAgain: boolean;
  /** True while a save is being sent. */
  busy: boolean;
  /** Why the last save was refused, shown under the New type field. */
  error?: string | undefined;
  onSave(category: string): void;
  onSortAgain(): void;
  /** Called when the person changes the choice or the text, so the page can drop an old error. */
  onEdit?: () => void;
  /** Shown just above the button (the page puts the failure of a send here). */
  children?: ReactNode;
}

// What the select holds. A real type is "type:" plus its name, so no type can equal a choice.
const NONE = 'none';
const NEW_TYPE = 'new';
const SORT_AGAIN = 'again';
const typeValue = (name: string) => `type:${name}`;

export function TypePicker({
  current,
  known,
  canSortAgain,
  busy,
  error,
  onSave,
  onSortAgain,
  onEdit,
  children,
}: Props) {
  const selectId = useId();

  // The current type is always a choice, even when it is not in the known list.
  const hasCurrent = current !== NOT_SORTED;
  const types =
    hasCurrent && !known.some((name) => categoryKey(name) === categoryKey(current))
      ? [...known, current]
      : known;
  const startingChoice = hasCurrent ? typeValue(canonicalCategory(current, types)) : NONE;

  const [choice, setChoice] = useState(startingChoice);
  const [newType, setNewType] = useState('');

  // The saved type changed (this person's save, a sort-again, or Claude's answer arriving). The
  // picker must stay mounted, or a keyboard user's focus would fall to the page, so it starts over
  // here instead of being given a new key. The New type draft goes too: after a save it has been
  // used, and after a change from elsewhere the list it was written against has moved on.
  const [seenCurrent, setSeenCurrent] = useState(current);
  if (current !== seenCurrent) {
    setSeenCurrent(current);
    setChoice(startingChoice);
    setNewType('');
  }

  function save() {
    if (choice === SORT_AGAIN) {
      onSortAgain();
    } else if (choice === NEW_TYPE) {
      // A spelling the household already uses is sent as they spell it ("soups" is "Soups").
      onSave(canonicalCategory(newType, types));
    } else if (choice.startsWith('type:')) {
      onSave(choice.slice('type:'.length));
    }
  }

  return (
    <>
      <div className="field">
        <label htmlFor={selectId}>Type</label>
        <select
          id={selectId}
          value={choice}
          onChange={(event) => {
            setChoice(event.target.value);
            onEdit?.();
          }}
        >
          {!hasCurrent && <option value={NONE}>Not sorted</option>}
          {types.map((name) => (
            <option key={name} value={typeValue(name)}>
              {name}
            </option>
          ))}
          <option value={NEW_TYPE}>New type…</option>
          {canSortAgain && <option value={SORT_AGAIN}>Let Claude sort it again</option>}
        </select>
      </div>
      {choice === NEW_TYPE && (
        <TextField
          // Typing is the next thing to do after choosing "New type…".
          autoFocus
          label="New type"
          type="text"
          maxLength={60}
          autoComplete="off"
          value={newType}
          error={error}
          onChange={(event) => {
            setNewType(event.target.value);
            onEdit?.();
          }}
        />
      )}
      {children}
      {/* "Not sorted" is not a type anyone can save, so there is nothing to send yet. */}
      <button type="button" disabled={busy || choice === NONE} onClick={save}>
        Save type
      </button>
    </>
  );
}
