import { describe, expect, it } from 'vitest';
import { messageFor } from './messages';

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
  'internal_error',
  'network_error',
  'unexpected_response',
];

const RULE_CODES = [
  'unknown_product',
  'unknown_stock',
  'insufficient_stock',
  'unknown_operation',
  'not_undoable',
  'already_undone',
  'undo_would_go_negative',
];

describe('messageFor', () => {
  it.each([...API_CODES, ...RULE_CODES])('has its own sentence for %s', (code) => {
    const message = messageFor(code);

    expect(message).not.toBe(FALLBACK);
    expect(message).toMatch(/^[A-Z].*[.]$/);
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

  it('never says food is safe or unsafe', () => {
    for (const code of [...API_CODES, ...RULE_CODES]) {
      expect(messageFor(code)).not.toMatch(/safe|spoil|expired food/i);
    }
  });
});
