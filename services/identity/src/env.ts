import { baseEnvSchema } from '@ticketing/platform';
import { z } from 'zod';

export const identityEnvSchema = baseEnvSchema.extend({
  HTTP_PORT: z.coerce.number().default(4001),
  GRPC_PORT: z.coerce.number().default(50051),
  DATABASE_URL: z.string().min(1),
  // .env holds the PEM on one line with literal "\n" (scripts/gen-dev-keys.sh).
  JWT_PRIVATE_KEY_PEM: z
    .string()
    .min(1)
    .transform((v) => v.replaceAll('\\n', '\n')),
  JWT_KID: z.string().min(1),
  SEED_ADMIN_EMAIL: z.string().optional(),
  SEED_ADMIN_PASSWORD: z.string().optional(),
});

export type IdentityEnv = z.infer<typeof identityEnvSchema>;
