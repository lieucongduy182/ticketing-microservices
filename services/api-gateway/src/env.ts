import { baseEnvSchema } from '@ticketing/platform';
import { z } from 'zod';

// z.coerce.boolean() treats the string "false" as true, so parse the literal.
const booleanString = z.enum(['true', 'false']).transform((v) => v === 'true');

export const gatewayEnvSchema = baseEnvSchema.extend({
  HTTP_PORT: z.coerce.number().default(4000),
  IDENTITY_GRPC_URL: z.string().min(1).default('localhost:50051'),
  CATALOG_GRPC_URL: z.string().min(1).default('localhost:50052'),
  INVENTORY_GRPC_URL: z.string().min(1).default('localhost:50053'),
  IDENTITY_JWKS_URL: z.url().default('http://localhost:4001/.well-known/jwks.json'),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:3001')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  COOKIE_SECURE: booleanString.default(false),
});

export type GatewayEnv = z.infer<typeof gatewayEnvSchema>;
