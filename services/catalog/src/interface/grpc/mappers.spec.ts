import { DomainError } from '@ticketing/ddd';
import { describe, expect, it } from 'vitest';
import { parseStartsAt } from './mappers.js';

describe('parseStartsAt', () => {
  it.each(['1', 'March 1, 2027', '2027-03-01 10:00', '2027-03-01T10:00:00', '2027-02-30T00:00:00Z', ''])(
    'rejects %j',
    (iso) => {
      expect(() => parseStartsAt(iso)).toThrow(DomainError);
    },
  );

  it.each([
    ['2027-03-01T10:00:00Z', '2027-03-01T10:00:00.000Z'],
    ['2027-03-01T10:00:00+07:00', '2027-03-01T03:00:00.000Z'],
  ])('accepts %s', (iso, utc) => {
    expect(parseStartsAt(iso).toISOString()).toBe(utc);
  });
});
