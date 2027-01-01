import { type GetAvailabilityResponse, type Hold, SeatStatus } from '@ticketing/contracts/inventory/v1';

export const toHoldJson = (h: Hold) => ({
  holdId: h.id,
  eventId: h.eventId,
  seatIds: h.seatIds,
  expiresAt: h.expiresAt,
  ttlSeconds: h.ttlSeconds,
});

export const toAvailabilityJson = (a: GetAvailabilityResponse) => ({
  seats: a.seats.map((s) => ({
    seatId: s.seatId,
    status: s.status === SeatStatus.SEAT_STATUS_SOLD ? 'SOLD' : 'HELD',
  })),
});
