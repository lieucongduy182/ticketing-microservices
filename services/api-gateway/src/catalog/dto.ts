import { z } from 'zod';

export const uuidParam = z.uuid();

const priceVnd = z.string().regex(/^\d+$/, 'priceVnd must be a digit string');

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
