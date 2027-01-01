import 'reflect-metadata';
import { fileURLToPath } from 'node:url';
import { protoFile } from '@ticketing/contracts';
import { bootstrapGrpcService, loadEnv, runMigrations } from '@ticketing/platform';
import { identityEnvSchema } from './env.js';
import { IdentityModule } from './identity.module.js';

const env = loadEnv(identityEnvSchema);
const migrationsFolder = fileURLToPath(new URL('./infrastructure/db/migrations', import.meta.url));

await bootstrapGrpcService({
  module: IdentityModule.forRoot(env),
  protoFiles: [protoFile('identity')],
  protoPackages: ['ticketing.identity.v1'],
  migrate: () => runMigrations(env.DATABASE_URL, migrationsFolder),
});
