import { describe, expect, it } from 'vitest';
import { conflictMessage, formatCountdown, seatState } from './holds';

describe('formatCountdown', () => {
  it.each([
    [0, '00:00'],
    [61, '01:01'],
    [-5, '00:00'],
    [600, '10:00'],
  ])('%i s -> %s', (s, text) => expect(formatCountdown(s)).toBe(text));
});

describe('seatState', () => {
  const availability = new Map<string, 'HELD' | 'SOLD'>([
    ['h', 'HELD'],
    ['s', 'SOLD'],
    ['m', 'HELD'],
  ]);
  const myHold = { holdId: 'x', seatIds: ['m'], ttlSeconds: 60 };

  it('maps each state', () => {
    expect(seatState('a', availability, myHold)).toBe('available');
    expect(seatState('h', availability, myHold)).toBe('held');
    expect(seatState('s', availability, myHold)).toBe('sold');
  });

  it('prefers mine over a HELD entry for the own seat', () => {
    expect(seatState('m', availability, myHold)).toBe('mine');
  });

  it('works without a hold', () => {
    expect(seatState('m', availability, null)).toBe('held');
  });
});

describe('conflictMessage', () => {
  it('names seats in input order, skipping unknown ids', () => {
    const labels = new Map([
      ['a', '101 · A3'],
      ['b', '101 · A4'],
    ]);
    expect(conflictMessage(['b', 'a'], labels)).toBe('Just taken: 101 · A4, 101 · A3');
    expect(conflictMessage(['a', 'zz'], labels)).toBe('Just taken: 101 · A3');
  });
});
