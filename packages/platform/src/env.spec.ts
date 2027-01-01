import { z } from 'zod';
import { baseEnvSchema, loadEnv } from './env.js';

describe('loadEnv', () => {
  it('lists every invalid key in one error', () => {
    expect(() => loadEnv(baseEnvSchema, { HTTP_PORT: 'abc' })).toThrow(
      /OTEL_SERVICE_NAME[\s\S]*HTTP_PORT|HTTP_PORT[\s\S]*OTEL_SERVICE_NAME/,
    );
  });

  it('applies defaults and coerces ports', () => {
    expect(loadEnv(baseEnvSchema, { OTEL_SERVICE_NAME: 'catalog', HTTP_PORT: '3001' })).toEqual({
      NODE_ENV: 'development',
      OTEL_SERVICE_NAME: 'catalog',
      LOG_LEVEL: 'info',
      HTTP_PORT: 3001,
    });
  });

  it('returns typed extra fields from an extended schema', () => {
    const schema = baseEnvSchema.extend({ DATABASE_URL: z.url() });
    const env = loadEnv(schema, {
      OTEL_SERVICE_NAME: 'catalog',
      HTTP_PORT: '3001',
      GRPC_PORT: '50051',
      DATABASE_URL: 'postgres://localhost/catalog',
    });
    const url: string = env.DATABASE_URL;
    expect(url).toBe('postgres://localhost/catalog');
    expect(env.GRPC_PORT).toBe(50051);
  });
});
