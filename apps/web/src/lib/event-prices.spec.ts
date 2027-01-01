import { describe, expect, it } from 'vitest';
import { isValidPrice, unpricedCodes } from './event-prices.js';

const sections = [
  { id: 'a', code: '101' },
  { id: 'b', code: '201' },
  { id: 'c', code: '202' },
];

describe('isValidPrice', () => {
  it.each(['1', '1000000', '90', '9223372036854775807'])('accepts %s', (v) => expect(isValidPrice(v)).toBe(true));
  it.each(['', '0', '007', '1.5', '-1', 'a1', '9223372036854775808', '18446744073709551617'])('rejects %j', (v) => expect(isValidPrice(v)).toBe(false));
});

describe('unpricedCodes', () => {
  it('lists sections with a missing or invalid price, in order', () => {
    expect(unpricedCodes(sections, { a: '100', c: '0' })).toEqual(['201', '202']);
  });
  it('is empty when every section is priced', () => {
    expect(unpricedCodes(sections, { a: '1', b: '2', c: '3' })).toEqual([]);
  });
});
