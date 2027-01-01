// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { EventLayout, LayoutSeat } from '../../lib/seat-map';
import { SeatMap } from './seat-map';

const seats = (prefix: string, count: number, y: number): LayoutSeat[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${i + 1}`,
    row: 'A',
    number: i + 1,
    x: 100 + i * 18,
    y,
  }));

const layout: EventLayout = {
  eventId: 'e1',
  publishedAt: '2027-01-01T00:00:00.000Z',
  venue: { id: 'v1', name: 'Arena', width: 1200, height: 900 },
  sections: [
    {
      id: 's1',
      code: '101',
      name: 'Section 101',
      svgPath: 'M90 90 H400 V120 H90 Z',
      priceVnd: '2500000',
      seats: seats('s1', 7, 100),
    },
    {
      id: 's2',
      code: '201',
      name: 'Section 201',
      svgPath: 'M90 190 H400 V220 H90 Z',
      priceVnd: '800000',
      seats: seats('s2', 2, 200),
    },
  ],
};

const openFirstSection = () => fireEvent.click(screen.getAllByTestId('section')[0]!);
const panel = () => screen.getByRole('region', { name: 'Your selection' });

describe('SeatMap', () => {
  it('shows every section on the overview', () => {
    render(<SeatMap layout={layout} />);
    expect(screen.getAllByTestId('section')).toHaveLength(2);
  });

  it('zooms into a section and shows its seats', () => {
    render(<SeatMap layout={layout} />);
    openFirstSection();
    expect(screen.getAllByTestId('seat')).toHaveLength(7);
    expect(screen.getByLabelText('Row A seat 1')).toBeDefined();
  });

  it('lists selected seats and their total', () => {
    render(<SeatMap layout={layout} />);
    openFirstSection();
    fireEvent.click(screen.getByLabelText('Row A seat 1'));
    fireEvent.click(screen.getByLabelText('Row A seat 2'));
    expect(within(panel()).getByText('101 · A1')).toBeDefined();
    expect(within(panel()).getByText('101 · A2')).toBeDefined();
    expect(within(panel()).getByTestId('total').textContent).toContain('5.000.000');
  });

  it('stops at six seats', () => {
    render(<SeatMap layout={layout} />);
    openFirstSection();
    for (let n = 1; n <= 7; n++) fireEvent.click(screen.getByLabelText(`Row A seat ${n}`));
    expect(screen.getByRole('alert').textContent).toBe('You can select up to 6 seats');
    expect(screen.getByLabelText('Row A seat 7').getAttribute('aria-pressed')).toBe('false');
  });

  it('clears the cap message when going back to the overview', () => {
    render(<SeatMap layout={layout} />);
    openFirstSection();
    for (let n = 1; n <= 7; n++) fireEvent.click(screen.getByLabelText(`Row A seat ${n}`));
    fireEvent.click(screen.getByRole('button', { name: /Back to overview/ }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores auto-repeated key presses', () => {
    render(<SeatMap layout={layout} />);
    openFirstSection();
    const seat = screen.getByLabelText('Row A seat 1');
    fireEvent.keyDown(seat, { key: 'Enter' });
    fireEvent.keyDown(seat, { key: 'Enter', repeat: true });
    expect(seat.getAttribute('aria-pressed')).toBe('true');
  });

  it('shows a note instead of an empty seat grid', () => {
    const empty = { ...layout.sections[0]!, id: 's3', code: '301', seats: [] };
    render(<SeatMap layout={{ ...layout, sections: [empty] }} />);
    fireEvent.click(screen.getByTestId('section'));
    expect(screen.getByText('No seats in this section.')).toBeDefined();
  });

  it('selects a seat with the keyboard', () => {
    render(<SeatMap layout={layout} />);
    fireEvent.keyDown(screen.getAllByTestId('section')[0]!, { key: 'Enter' });
    fireEvent.keyDown(screen.getByLabelText('Row A seat 3'), { key: 'Enter' });
    expect(screen.getByLabelText('Row A seat 3').getAttribute('aria-pressed')).toBe('true');
  });
});
