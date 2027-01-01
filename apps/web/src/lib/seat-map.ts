import type { KeyboardEvent } from 'react';

export interface LayoutSeat {
  id: string;
  row: string;
  number: number;
  x: number;
  y: number;
}

export interface LayoutSection {
  id: string;
  code: string;
  name: string;
  svgPath: string;
  priceVnd: string | null;
  seats: LayoutSeat[];
}

export interface EventLayout {
  eventId: string;
  publishedAt: string | null;
  venue?: { id: string; name: string; width: number; height: number };
  sections: LayoutSection[];
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const SEAT_CAP = 6;
const PALETTE = ['#e63946', '#f4a261', '#8e7dbe', '#2a9d8f', '#457b9d', '#6b7280'] as const;
const LAST_COLOR = PALETTE[PALETTE.length - 1];

export const sectionBounds = (section: LayoutSection, padding = 20): Bounds => {
  if (section.seats.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const xs = section.seats.map((s) => s.x);
  const ys = section.seats.map((s) => s.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  return {
    x: minX - padding,
    y: minY - padding,
    width: Math.max(...xs) - minX + 2 * padding,
    height: Math.max(...ys) - minY + 2 * padding,
  };
};

export const tierColors = (sections: LayoutSection[]): Map<string, string> => {
  const prices = [
    ...new Set(sections.flatMap((s) => (s.priceVnd === null ? [] : [s.priceVnd]))),
  ].sort((a, b) => {
    const diff = BigInt(b) - BigInt(a);
    return diff > 0n ? 1 : diff < 0n ? -1 : 0;
  });
  return new Map(
    sections.map((s) => [
      s.id,
      s.priceVnd === null ? LAST_COLOR : (PALETTE[prices.indexOf(s.priceVnd)] ?? LAST_COLOR),
    ]),
  );
};

export const toggleSeat = (
  selected: string[],
  seatId: string,
  max = SEAT_CAP,
): { selected: string[]; error?: 'MAX_REACHED' } => {
  if (selected.includes(seatId)) return { selected: selected.filter((id) => id !== seatId) };
  if (selected.length >= max) return { selected, error: 'MAX_REACHED' };
  return { selected: [...selected, seatId] };
};

// SVG shapes are not buttons; these props give them button semantics for keyboard and screen-reader users.
export const pressable = (onPress: () => void) => ({
  role: 'button',
  tabIndex: 0,
  onClick: onPress,
  onKeyDown: (e: KeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    // A held key auto-repeats; toggling on every repeat would flip the seat on and off.
    if (!e.repeat) onPress();
  },
});
