import { z } from 'zod';

/** 50 only bounds the payload; the real per-account cap is enforced by inventory. */
export const holdSeatsBody = z.object({
  seatIds: z.array(z.uuid()).min(1).max(50),
  idempotencyKey: z.uuid(),
});

export type HoldSeatsBody = z.infer<typeof holdSeatsBody>;
