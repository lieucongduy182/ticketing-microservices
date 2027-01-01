import { type GetAvailabilityResponse, type Hold, SeatStatus } from '@ticketing/contracts/inventory/v1';

export const toHoldJson = (h: Hold) => ({
  holdId: h.id,
  eventId: h.eventId,
  seatIds: h.seatIds,
  expiresAt: h.expiresAt,
  ttlSeconds: h.ttlSeconds,
});

const SEAT_STATUS_JSON: Partial<Record<SeatStatus, 'HELD' | 'SOLD'>> = {
  [SeatStatus.SEAT_STATUS_HELD]: 'HELD',
  [SeatStatus.SEAT_STATUS_SOLD]: 'SOLD',
};

// An unknown status is dropped rather than guessed; a listed seat the web can't classify would mislead.
export const toAvailabilityJson = (a: GetAvailabilityResponse) => ({
  seats: a.seats.flatMap((s) => {
    const status = SEAT_STATUS_JSON[s.status];
    return status ? [{ seatId: s.seatId, status }] : [];
  }),
});
