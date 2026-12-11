import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { knownFilter, useStockTableState } from './useStockTableState';

const KEY = 'pantry.stockTable.v1';

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('useStockTableState', () => {
  it('starts with every place and type, ordered by product A to Z', () => {
    const { result } = renderHook(() => useStockTableState());

    expect(result.current.filter).toEqual({ place: null, type: null });
    expect(result.current.order).toEqual({ column: 'product', direction: 'asc' });
  });

  it('sortBy flips the direction on the current column and starts at asc on another', () => {
    const { result } = renderHook(() => useStockTableState());

    act(() => result.current.sortBy('product'));
    expect(result.current.order).toEqual({ column: 'product', direction: 'desc' });
    act(() => result.current.sortBy('product'));
    expect(result.current.order).toEqual({ column: 'product', direction: 'asc' });

    act(() => result.current.sortBy('quantity'));
    expect(result.current.order).toEqual({ column: 'quantity', direction: 'asc' });
    act(() => result.current.sortBy('quantity'));
    act(() => result.current.sortBy('date'));
    expect(result.current.order).toEqual({ column: 'date', direction: 'asc' });
  });

  it('filter and order are still there after unmount and remount', () => {
    const first = renderHook(() => useStockTableState());
    act(() => {
      first.result.current.setPlace('Basement');
      first.result.current.setType('Soups');
      first.result.current.sortBy('date');
      first.result.current.sortBy('date');
    });
    first.unmount();

    const second = renderHook(() => useStockTableState());

    expect(second.result.current.filter).toEqual({ place: 'Basement', type: 'Soups' });
    expect(second.result.current.order).toEqual({ column: 'date', direction: 'desc' });
  });

  it('keeps "not sorted yet" (an empty type) as a real choice, apart from all types', () => {
    const first = renderHook(() => useStockTableState());
    act(() => first.result.current.setType(''));
    first.unmount();

    const second = renderHook(() => useStockTableState());

    expect(second.result.current.filter.type).toBe('');
  });

  it.each([
    ['text that is not JSON', 'not json'],
    ['JSON of the wrong kind', '[1, 2]'],
    ['a place that is a number', '{"place":5,"type":null,"column":"product","direction":"asc"}'],
    [
      'a column that does not exist',
      '{"place":null,"type":null,"column":"price","direction":"asc"}',
    ],
    [
      'a direction that does not exist',
      '{"place":null,"type":null,"column":"date","direction":"up"}',
    ],
    ['null', 'null'],
  ])('ignores unreadable content: %s', (_name, stored) => {
    sessionStorage.setItem(KEY, stored);

    const { result } = renderHook(() => useStockTableState());

    expect(result.current.filter).toEqual({ place: null, type: null });
    expect(result.current.order).toEqual({ column: 'product', direction: 'asc' });
  });

  it('still works when sessionStorage cannot be used', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });

    const { result } = renderHook(() => useStockTableState());
    act(() => result.current.setPlace('Pantry'));

    expect(result.current.filter.place).toBe('Pantry');
  });
});

describe('knownFilter', () => {
  const places = ['Basement', 'Pantry'];
  const types = ['Soups', ''];

  it('keeps a place and type that are still in the pantry, ignoring capitals and spaces', () => {
    const filter = { place: ' basement', type: 'SOUPS' };

    expect(knownFilter(filter, places, types)).toBe(filter);
  });

  it('keeps "not sorted yet" while some product is unsorted', () => {
    const filter = { place: null, type: '' };

    expect(knownFilter(filter, places, types)).toBe(filter);
  });

  it('falls back to all for a kept place or type that is no longer in the pantry', () => {
    expect(knownFilter({ place: 'Garage', type: 'Soups' }, places, types)).toEqual({
      place: null,
      type: 'Soups',
    });
    expect(knownFilter({ place: 'Pantry', type: 'Drinks' }, places, types)).toEqual({
      place: 'Pantry',
      type: null,
    });
    expect(knownFilter({ place: 'Pantry', type: '' }, places, ['Soups'])).toEqual({
      place: 'Pantry',
      type: null,
    });
  });
});
