import { describe, expect, it } from 'vitest';
import { isUncertainFailure, messageFor } from './messages';

const FALLBACK = messageFor('some_code_nobody_has_heard_of');

const API_CODES = [
  'invalid_request',
  'request_too_large',
  'not_signed_in',
  'not_in_household',
  'host_not_allowed',
  'origin_not_allowed',
  'not_found',
  'operation_id_reused',
  'store_unavailable',
  'journal_changed',
  'internal_error',
  'network_error',
  'unexpected_response',
];

// What the BOGO routes send, and what the browser itself raises while preparing an upload.
const BOGO_CODES = [
  'bogo_off',
  'reading_gone',
  'too_many_pages',
  'page_tries_used',
  'page_failed',
  'claude_unavailable',
  'no_items',
  'invalid_dates',
  'ad_replaced',
  'unknown_item',
  'unsupported_file',
  'unreadable_file',
];

const RULE_CODES = [
  'unknown_product',
  'unknown_stock',
  'insufficient_stock',
  'unknown_operation',
  'not_undoable',
  'already_undone',
  'undo_would_go_negative',
  'category_set_by_person',
];

describe('messageFor', () => {
  it.each([...API_CODES, ...BOGO_CODES, ...RULE_CODES])('has its own sentence for %s', (code) => {
    const message = messageFor(code);

    expect(message).not.toBe(FALLBACK);
    expect(message).toMatch(/^[A-Z].*[.]$/);
  });

  it('category_set_by_person has a message', () => {
    expect(messageFor('category_set_by_person')).toBe(
      'Someone has already chosen a type for that product.',
    );
  });

  it('falls back to a generic sentence for an unknown code', () => {
    expect(FALLBACK).toMatch(/something went wrong/i);
  });

  it('does not treat built-in object keys as codes', () => {
    expect(messageFor('constructor')).toBe(FALLBACK);
    expect(messageFor('__proto__')).toBe(FALLBACK);
    expect(messageFor('toString')).toBe(FALLBACK);
  });

  it('tells the person a reused operation id may mean the change was already saved', () => {
    expect(messageFor('operation_id_reused')).toBe(
      'This may already have been saved. The pantry has been refreshed: check it before trying again.',
    );
  });

  it('tells the person a changed pantry file needs a restart, not another try', () => {
    expect(messageFor('journal_changed')).toMatch(/restart/i);
    expect(messageFor('journal_changed')).not.toMatch(/in a moment/i);
  });

  it('does not reload the pantry after a changed pantry file: nothing was saved', () => {
    expect(isUncertainFailure('journal_changed')).toBe(false);
  });

  it('never says food is safe or unsafe', () => {
    for (const code of [...API_CODES, ...BOGO_CODES, ...RULE_CODES]) {
      expect(messageFor(code)).not.toMatch(/safe|spoil|expired food/i);
    }
  });
});
