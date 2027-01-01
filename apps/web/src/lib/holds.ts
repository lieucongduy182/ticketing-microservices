import { ApiError, apiFetch } from './api';

export type Availability = Map<string, 'HELD' | 'SOLD'>;
export type MyHold = { holdId: string; seatIds: string[]; ttlSeconds: number };
export type SeatState = 'available' | 'mine' | 'held' | 'sold';

export const seatState = (
  seatId: string,
  availability: Availability,
  myHold: MyHold | null,
): SeatState => {
  if (myHold?.seatIds.includes(seatId)) return 'mine';
  const status = availability.get(seatId);
  return status === 'SOLD' ? 'sold' : status === 'HELD' ? 'held' : 'available';
};

export const formatCountdown = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

export const conflictMessage = (seatIds: string[], labels: Map<string, string>): string =>
  `Just taken: ${seatIds.flatMap((id) => labels.get(id) ?? []).join(', ')}`;

export const fetchAvailability = async (eventId: string): Promise<Availability> => {
  const { seats } = await apiFetch<{ seats: { seatId: string; status: 'HELD' | 'SOLD' }[] }>(
    `/events/${eventId}/availability`,
    { cache: 'no-store' },
  );
  return new Map(seats.map((s) => [s.seatId, s.status]));
};

// "No active hold" (404) and "not logged in" (401) are the normal answers, not errors.
export const fetchMyHold = async (eventId: string): Promise<MyHold | null> => {
  try {
    return await apiFetch<MyHold>(`/events/${eventId}/holds/me`, { cache: 'no-store' });
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 401)) return null;
    throw e;
  }
};

export const holdSeats = (eventId: string, seatIds: string[], idempotencyKey: string) =>
  apiFetch<MyHold>(`/events/${eventId}/holds`, {
    method: 'POST',
    body: JSON.stringify({ seatIds, idempotencyKey }),
  });

export const releaseHold = (holdId: string) =>
  apiFetch<void>(`/holds/${holdId}`, { method: 'DELETE' });

export const unavailableSeatIds = (e: ApiError): string[] => {
  const ids = (e.details as { unavailableSeatIds?: unknown } | undefined)?.unavailableSeatIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
};
