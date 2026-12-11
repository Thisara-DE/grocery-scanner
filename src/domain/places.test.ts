import { describe, expect, it } from 'vitest';
import { PLACES, placeFor } from './places';

describe('PLACES', () => {
  it('are the three household places, in the order the household gave', () => {
    expect(PLACES).toEqual(['Kitchen Pantry', 'Kitchen Cupboard', 'Basement']);
  });
});

describe('placeFor', () => {
  it('gives the place itself for its exact name', () => {
    for (const place of PLACES) expect(placeFor(place)).toBe(place);
  });

  it('gives the house spelling for a name that differs only by capitals or spaces', () => {
    expect(placeFor('kitchen pantry')).toBe('Kitchen Pantry');
    expect(placeFor('  KITCHEN   cupboard ')).toBe('Kitchen Cupboard');
  });

  it('gives null for any other place, and for nothing', () => {
    expect(placeFor('Garage shelf')).toBeNull();
    expect(placeFor('Pantry')).toBeNull();
    expect(placeFor('')).toBeNull();
  });
});
