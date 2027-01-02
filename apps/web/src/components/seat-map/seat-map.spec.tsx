// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ApiError, apiFetch } from '../../lib/api';
import type { EventLayout, LayoutSeat } from '../../lib/seat-map';
import { SeatMap } from './seat-map';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig<typeof import('../../lib/api')>()),
  apiFetch: vi.fn(),
}));

const api = vi.mocked(apiFetch);
const notFound = () => new ApiError(404, 'NOT_FOUND', 'no hold');
let availability: { seatId: string; status: 'HELD' | 'SOLD' }[];
let myHold: { holdId: string; eventId: string; seatIds: string[]; expiresAt: string; ttlSeconds: number } | null;
let onHold: (body: { seatIds: string[]; idempotencyKey: string }) => unknown;

beforeEach(() => {
  availability = [];
  myHold = null;
  onHold = () => {
    throw new Error('unexpected hold');
  };
  api.mockReset();
  push.mockReset();
  api.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.endsWith('/availability')) return { seats: availability };
    if (path.endsWith('/holds/me')) {
      if (!myHold) throw notFound();
      return myHold;
    }
    if (path.endsWith('/holds')) return onHold(JSON.parse(String(init?.body)));
    return undefined;
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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
    render(<SeatMap eventId="e1" layout={layout} />);
    expect(screen.getAllByTestId('section')).toHaveLength(2);
  });

  it('zooms into a section and shows its seats', () => {
    render(<SeatMap eventId="e1" layout={layout} />);
    openFirstSection();
    expect(screen.getAllByTestId('seat')).toHaveLength(7);
    expect(screen.getByLabelText('Row A seat 1')).toBeDefined();
  });

  it('lists selected seats and their total', () => {
    render(<SeatMap eventId="e1" layout={layout} />);
    openFirstSection();
    fireEvent.click(screen.getByLabelText('Row A seat 1'));
    fireEvent.click(screen.getByLabelText('Row A seat 2'));
    expect(within(panel()).getByText('101 · A1')).toBeDefined();
    expect(within(panel()).getByText('101 · A2')).toBeDefined();
    expect(within(panel()).getByTestId('total').textContent).toContain('5.000.000');
  });

  it('stops at six seats', () => {
    render(<SeatMap eventId="e1" layout={layout} />);
    openFirstSection();
    for (let n = 1; n <= 7; n++) fireEvent.click(screen.getByLabelText(`Row A seat ${n}`));
    expect(screen.getByRole('alert').textContent).toBe('You can select up to 6 seats');
    expect(screen.getByLabelText('Row A seat 7').getAttribute('aria-pressed')).toBe('false');
  });

  it('clears the cap message when going back to the overview', () => {
    render(<SeatMap eventId="e1" layout={layout} />);
    openFirstSection();
    for (let n = 1; n <= 7; n++) fireEvent.click(screen.getByLabelText(`Row A seat ${n}`));
    fireEvent.click(screen.getByRole('button', { name: /Back to overview/ }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores auto-repeated key presses', () => {
    render(<SeatMap eventId="e1" layout={layout} />);
    openFirstSection();
    const seat = screen.getByLabelText('Row A seat 1');
    fireEvent.keyDown(seat, { key: 'Enter' });
    fireEvent.keyDown(seat, { key: 'Enter', repeat: true });
    expect(seat.getAttribute('aria-pressed')).toBe('true');
  });

  it('shows a note instead of an empty seat grid', () => {
    const empty = { ...layout.sections[0]!, id: 's3', code: '301', seats: [] };
    render(<SeatMap eventId="e1" layout={{ ...layout, sections: [empty] }} />);
    fireEvent.click(screen.getByTestId('section'));
    expect(screen.getByText('No seats in this section.')).toBeDefined();
  });

  it('selects a seat with the keyboard', () => {
    render(<SeatMap eventId="e1" layout={layout} />);
    fireEvent.keyDown(screen.getAllByTestId('section')[0]!, { key: 'Enter' });
    fireEvent.keyDown(screen.getByLabelText('Row A seat 3'), { key: 'Enter' });
    expect(screen.getByLabelText('Row A seat 3').getAttribute('aria-pressed')).toBe('true');
  });

  it('greys out a held seat and ignores clicks on it', async () => {
    availability = [{ seatId: 's1-2', status: 'HELD' }];
    render(<SeatMap eventId="e1" layout={layout} />);
    openFirstSection();
    await waitFor(() =>
      expect(screen.getByLabelText('Row A seat 2, held').getAttribute('class')).toContain('seat-held'),
    );
    const seat = screen.getByLabelText('Row A seat 2, held');
    expect(seat.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(seat);
    expect(within(panel()).queryByText('101 · A2')).toBeNull();
  });

  it('drops conflicting seats from the selection and names them', async () => {
    onHold = () => {
      throw new ApiError(409, 'ALREADY_EXISTS', 'taken', { unavailableSeatIds: ['s1-2'] });
    };
    render(<SeatMap eventId="e1" layout={layout} />);
    openFirstSection();
    fireEvent.click(screen.getByLabelText('Row A seat 1'));
    fireEvent.click(screen.getByLabelText('Row A seat 2'));
    fireEvent.click(screen.getByRole('button', { name: 'Hold seats' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Just taken: 101 · A2'));
    expect(within(panel()).queryByText('101 · A2')).toBeNull();
    expect(within(panel()).getByText('101 · A1')).toBeDefined();
  });

  it('counts a hold down and shows it expired at 00:00', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    myHold = {
      holdId: 'h1',
      eventId: 'e1',
      seatIds: ['s1-1'],
      expiresAt: '2027-01-01T00:00:03.000Z',
      ttlSeconds: 3,
    };
    render(<SeatMap eventId="e1" layout={layout} />);
    await act(async () => {});
    expect(screen.getByText('00:03')).toBeDefined();
    myHold = null;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.getByText('00:00')).toBeDefined();
    expect(screen.getByText('Hold expired')).toBeDefined();
  });

  it('polls availability every 15 s only while the tab is visible', async () => {
    vi.useFakeTimers();
    render(<SeatMap eventId="e1" layout={layout} />);
    await act(async () => {});
    const count = () => api.mock.calls.filter(([p]) => String(p).endsWith('/availability')).length;
    const before = count();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(count()).toBe(before + 1);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000);
    });
    expect(count()).toBe(before + 1);
  });

  it('asks to choose again when a 409 names no known seat', async () => {
    onHold = () => {
      throw new ApiError(409, 'ALREADY_EXISTS', 'taken', { unavailableSeatIds: [] });
    };
    render(<SeatMap eventId="e1" layout={layout} />);
    openFirstSection();
    fireEvent.click(screen.getByLabelText('Row A seat 1'));
    fireEvent.click(screen.getByRole('button', { name: 'Hold seats' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('Some seats were just taken. Please choose again.'),
    );
  });

  it('goes to login and back when Hold answers 401', async () => {
    onHold = () => {
      throw new ApiError(401, 'UNAUTHENTICATED', 'no');
    };
    render(<SeatMap eventId="e1" layout={layout} />);
    openFirstSection();
    fireEvent.click(screen.getByLabelText('Row A seat 1'));
    fireEvent.click(screen.getByRole('button', { name: 'Hold seats' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/login?next=/events/e1'));
  });

  it('says the time keeps running when a hold is replaced', async () => {
    myHold = { holdId: 'h1', eventId: 'e1', seatIds: ['s1-1'], expiresAt: '', ttlSeconds: 60 };
    onHold = (body) => ({ ...myHold!, seatIds: body.seatIds });
    render(<SeatMap eventId="e1" layout={layout} />);
    openFirstSection();
    await waitFor(() =>
      expect(screen.getByLabelText('Row A seat 1').getAttribute('aria-pressed')).toBe('true'),
    );
    fireEvent.click(screen.getByLabelText('Row A seat 2'));
    fireEvent.click(screen.getByRole('button', { name: 'Update hold' }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('Seats changed. Your time keeps running.'),
    );
  });

  it('drops a selected seat that turns held on a poll', async () => {
    vi.useFakeTimers();
    render(<SeatMap eventId="e1" layout={layout} />);
    openFirstSection();
    await act(async () => {});
    fireEvent.click(screen.getByLabelText('Row A seat 1'));
    expect(within(panel()).getByText('101 · A1')).toBeDefined();
    availability = [{ seatId: 's1-1', status: 'HELD' }];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(within(panel()).queryByText('101 · A1')).toBeNull();
  });

  it('never runs two reloads at once', async () => {
    vi.useFakeTimers();
    let running = 0;
    let peak = 0;
    api.mockImplementation(async (path: string) => {
      if (!path.endsWith('/availability')) throw notFound();
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 500));
      running--;
      return { seats: [] };
    });
    render(<SeatMap eventId="e1" layout={layout} />);
    openFirstSection();
    fireEvent.click(screen.getByRole('button', { name: /Back to overview/ }));
    openFirstSection();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(peak).toBe(1);
  });
});
