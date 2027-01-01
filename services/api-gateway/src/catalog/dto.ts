import { z } from 'zod';

export const uuidParam = z.uuid();

const INT64_MAX = 9223372036854775807n;

// The gRPC client wraps int64 strings modulo 2^64, so an oversized price must be rejected here.
const priceVnd = z
  .string()
  .refine((v) => /^[1-9]\d{0,18}$/.test(v) && BigInt(v) <= INT64_MAX, 'priceVnd must be a positive int64 integer without leading zeros');

export const createEventBody = z.object({
  venueId: z.uuid(),
  name: z.string().trim().min(1),
  startsAt: z.iso.datetime({ offset: true }),
  prices: z.array(z.object({ sectionId: z.uuid(), priceVnd })),
});

export type CreateEventBody = z.infer<typeof createEventBody>;

/** Only the literal 'true' asks for a draft; any other value is treated as absent. */
export const layoutQuery = z.object({
  includeDraft: z.literal('true').optional().catch(undefined),
});

export type LayoutQuery = z.infer<typeof layoutQuery>;
