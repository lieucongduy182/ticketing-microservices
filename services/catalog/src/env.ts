import { baseEnvSchema } from '@ticketing/platform';
import { z } from 'zod';

export const catalogEnvSchema = baseEnvSchema.extend({
  HTTP_PORT: z.coerce.number().default(4002),
  GRPC_PORT: z.coerce.number().default(50052),
  DATABASE_URL: z.string().min(1),
});

export type CatalogEnv = z.infer<typeof catalogEnvSchema>;
