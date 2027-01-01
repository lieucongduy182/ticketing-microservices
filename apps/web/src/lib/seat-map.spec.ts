import { describe, expect, it } from 'vitest';
import { formatVnd } from './format';
import { type LayoutSection, sectionBounds, tierColors, toggleSeat } from './seat-map';

const section = (id: string, priceVnd: string | null): LayoutSection => ({
  id,
  code: id,
  name: `Section ${id}`,
  svgPath: 'M0 0 Z',
  priceVnd,
  seats: [],
});

describe('sectionBounds', () => {
  it('wraps the seats with padding', () => {
    const s = {
      ...section('a', '1'),
      seats: [
        { id: '1', row: 'A', number: 1, x: 100, y: 50 },
        { id: '2', row: 'B', number: 2, x: 140, y: 75 },
      ],
    };
    expect(sectionBounds(s, 20)).toEqual({ x: 80, y: 30, width: 80, height: 65 });
  });

  it('gives a section without seats finite, empty bounds', () => {
    expect(sectionBounds(section('empty', '1'))).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });
});

describe('tierColors', () => {
  it('colors distinct prices from the most expensive down', () => {
    const colors = tierColors([
      section('cheap', '800000'),
      section('top', '2500000'),
      section('mid', '1800000'),
    ]);
    expect(colors.get('top')).toBe('#e63946');
    expect(colors.get('mid')).toBe('#f4a261');
    expect(colors.get('cheap')).toBe('#8e7dbe');
  });

  it('gives unpriced sections the last color without ranking them', () => {
    const colors = tierColors([section('draft', null), section('top', '2500000')]);
    expect(colors.get('draft')).toBe('#6b7280');
    expect(colors.get('top')).toBe('#e63946');
  });
});

describe('toggleSeat', () => {
  it('adds and removes a seat', () => {
    expect(toggleSeat([], 'a')).toEqual({ selected: ['a'] });
    expect(toggleSeat(['a', 'b'], 'a')).toEqual({ selected: ['b'] });
  });

  it('refuses a seventh seat and keeps the selection', () => {
    const six = ['1', '2', '3', '4', '5', '6'];
    expect(toggleSeat(six, '7')).toEqual({ selected: six, error: 'MAX_REACHED' });
  });
});

describe('formatVnd', () => {
  it('formats VND with vi-VN grouping', () => {
    expect(formatVnd('2500000')).toContain('2.500.000');
  });

  it('labels a missing price', () => {
    expect(formatVnd(null)).toBe('No price');
  });
});
