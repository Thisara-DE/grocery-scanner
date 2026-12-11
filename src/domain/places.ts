// The places stock is kept in. New stock goes only to one of these; older entries may carry
// other free-typed places, which stay as they were so the journal always replays.
// Pure, like the rest of the domain.

import { categoryKey } from './categories';

/** The household's places, in the order they want them listed. */
export const PLACES: readonly string[] = ['Kitchen Pantry', 'Kitchen Cupboard', 'Basement'];

/** The house spelling of `text` when it names one of PLACES (capitals and spaces aside), else null. */
export function placeFor(text: string): string | null {
  const key = categoryKey(text);
  return PLACES.find((place) => categoryKey(place) === key) ?? null;
}

/** The message for a place that is not one of PLACES. */
export const MESSAGE_CHOOSE_PLACE = 'Choose a place';
