import { describe, expect, it } from 'vitest';
import {
  isPresaleUnit,
  PRESALE_MAX_UNIT_PRICE_KOBO,
  presaleDetailsSchema,
  presaleUnits,
} from './presale.js';

const valid = { unit_price_kobo: 500_000, quantity: 20, unit: 'crate' };

function issuePaths(body: unknown): string[] {
  const result = presaleDetailsSchema.safeParse(body);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
}

describe('presaleDetailsSchema', () => {
  it('accepts a price, a quantity and a unit', () => {
    expect(presaleDetailsSchema.parse(valid)).toEqual(valid);
  });

  it.each([0, -100, 1.5, PRESALE_MAX_UNIT_PRICE_KOBO + 1])('rejects the price %j', (price) => {
    expect(issuePaths({ ...valid, unit_price_kobo: price })).toEqual(['unit_price_kobo']);
  });

  it('accepts the highest price', () => {
    expect(issuePaths({ ...valid, unit_price_kobo: PRESALE_MAX_UNIT_PRICE_KOBO })).toEqual([]);
  });

  it.each([0, -1, 1.0001])('rejects the quantity %j', (quantity) => {
    expect(issuePaths({ ...valid, unit: 'kg', quantity })).toEqual(['quantity']);
  });

  it('takes part of a kg but not of a crate', () => {
    expect(issuePaths({ ...valid, unit: 'kg', quantity: 12.5 })).toEqual([]);
    expect(issuePaths({ ...valid, quantity: 12.5 })).toEqual(['quantity']);
  });

  it('rejects a unit the form does not offer', () => {
    expect(issuePaths({ ...valid, unit: 'tonne' })).toEqual(['unit']);
  });

  it('rejects unknown fields, such as a status or title', () => {
    expect(issuePaths({ ...valid, status: 'active' })).toEqual(['']);
    expect(issuePaths({ ...valid, title: 'Tomatoes' })).toEqual(['']);
  });

  it('needs every field', () => {
    expect(issuePaths({}).sort()).toEqual(['quantity', 'unit', 'unit_price_kobo']);
  });
});

describe('isPresaleUnit', () => {
  it('knows the offered units only', () => {
    expect(presaleUnits.every(isPresaleUnit)).toBe(true);
    expect(isPresaleUnit('tonne')).toBe(false);
  });
});
