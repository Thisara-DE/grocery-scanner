// What the person sees when something goes wrong. The UI always shows `messageFor(code)` and never
// the server's own `message`: that text is written for developers and can echo what the user typed.
// Wording describes what happened and what to do next; it never says food is safe or unsafe.

import type { RuleCode } from '../domain/apply';

// The `code` values the API itself sends (src/server/app.ts, src/server/bogo-routes.ts and
// src/server/wishlist-routes.ts), plus the ones this browser code raises when there is no usable
// answer (src/web/api.ts) or a chosen file cannot be used (the weekly ad upload).
type ApiCode =
  | 'invalid_request'
  | 'request_too_large'
  | 'not_signed_in'
  | 'not_in_household'
  | 'host_not_allowed'
  | 'origin_not_allowed'
  | 'not_found'
  | 'operation_id_reused'
  | 'store_unavailable'
  | 'journal_changed'
  | 'internal_error'
  | 'network_error'
  | 'unexpected_response'
  | 'bogo_off'
  | 'reading_gone'
  | 'too_many_pages'
  | 'page_tries_used'
  | 'page_failed'
  | 'claude_unavailable'
  | 'no_items'
  | 'invalid_dates'
  | 'ad_replaced'
  | 'unknown_item'
  | 'unsupported_file'
  | 'unreadable_file'
  | 'invalid_wish'
  | 'duplicate_wish'
  | 'wishlist_full'
  | 'unknown_wish'
  | 'wishlist_unavailable'
  | 'wishlist_store_unavailable';

// `Record<..., string>` makes the compiler list any code that has no sentence yet, so a new
// RuleCode in the domain cannot be forgotten here.
const MESSAGES: Record<ApiCode | RuleCode, string> = {
  invalid_request: 'Something in that request was not right. Check what you entered and try again.',
  request_too_large: 'That is too much to send in one go. Try again with less.',
  not_signed_in: 'You are not signed in. Sign in and try again.',
  not_in_household: 'This account is not part of the household, so it cannot use the pantry.',
  host_not_allowed:
    'The pantry was opened from an address it does not accept. Open it from the computer it runs on.',
  origin_not_allowed:
    'The pantry refused that request because it came from another site. Reload the page and try again.',
  not_found: 'We could not find that. It may have been moved or removed.',
  operation_id_reused:
    'This may already have been saved. The pantry has been refreshed: check it before trying again.',
  store_unavailable:
    'The pantry could not be saved, so nothing was changed. Try again in a moment.',
  journal_changed:
    'The pantry file was changed outside the app, so nothing was saved. Restart the pantry app before making more changes.',
  internal_error: 'Something went wrong on our side. Try again in a moment.',
  network_error: 'We could not reach the pantry. Check your connection and try again.',
  unexpected_response: 'The pantry sent back something we could not understand. Try again.',

  bogo_off: 'Uploading an ad is not available here.',
  reading_gone: 'The reading was lost. Start again.',
  too_many_pages: 'An ad can have at most 40 pages. Choose fewer pages and try again.',
  page_tries_used: 'That page could not be read after several tries.',
  page_failed: 'That page could not be read.',
  claude_unavailable:
    'Claude cannot be reached right now, so reading stopped. Nothing was changed.',
  no_items: 'No buy-one-get-one-free deals were found, so nothing was saved.',
  invalid_dates: 'The sale dates are not right. Use real days, with the end on or after the start.',
  ad_replaced:
    'The weekly ad was replaced by a newer one, so that change was not made. The new ad is shown.',
  unknown_item: 'That item is no longer on the ad.',
  unsupported_file: 'That file is not a PDF or a picture. Choose a PDF or photos of the ad.',
  unreadable_file: 'That file could not be opened. Choose another one.',

  // The wishlist routes' own sentences, word for word. wishlist_store_unavailable is its own code
  // because the pantry's store_unavailable says the pantry could not be saved.
  invalid_wish: 'A wishlist item needs 2 to 80 characters',
  duplicate_wish: 'That is already on the wishlist',
  wishlist_full: 'The wishlist is full (100 items). Remove one first',
  unknown_wish: 'That item is not on the wishlist',
  wishlist_unavailable: 'The wishlist could not be loaded',
  wishlist_store_unavailable:
    'The wishlist could not be saved. Nothing was changed; try again in a moment',

  unknown_product: 'That product is not in the pantry.',
  unknown_stock: 'That stock entry is no longer in the pantry. Reload the page and try again.',
  insufficient_stock: 'There is not enough in stock to do that.',
  unknown_operation: 'We could not find the change you wanted to undo.',
  not_undoable: 'That change cannot be undone.',
  already_undone: 'That change has already been undone.',
  undo_would_go_negative: 'Undoing that would take the stock below zero, so it was not undone.',
  category_set_by_person: 'Someone has already chosen a type for that product.',
  unknown_place:
    'Choose Kitchen Pantry, Kitchen Cupboard or Basement. If the list looks different, reload the page.',
};

const FALLBACK_MESSAGE = 'Something went wrong. Try again.';

// Failures where the server may or may not have saved the change (the answer was lost, garbled, or
// the store failed part-way). The pantry on screen can be out of date after one of these, so the
// pages load it again and the person checks it before trying again. `journal_changed` is not one:
// nothing was saved, and the server still holds the old pantry until it restarts.
const UNCERTAIN_CODES: ReadonlySet<string> = new Set([
  'operation_id_reused',
  'network_error',
  'unexpected_response',
  'store_unavailable',
]);

/** True when a failed save may still have been saved, so the pantry should be loaded again. */
export const isUncertainFailure = (code: string): boolean => UNCERTAIN_CODES.has(code);

/** A plain sentence for an error code, with a generic one for any code we do not know. */
export function messageFor(code: string): string {
  // hasOwn, not `code in MESSAGES`, so a code like "constructor" cannot match a built-in key.
  return Object.hasOwn(MESSAGES, code) ? MESSAGES[code as ApiCode | RuleCode] : FALLBACK_MESSAGE;
}
