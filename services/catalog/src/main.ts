import 'reflect-metadata';
import { fileURLToPath } from 'node:url';
import { protoFile } from '@ticketing/contracts';
import { bootstrapGrpcService, loadEnv, runMigrations } from '@ticketing/platform';
import { CatalogModule } from './catalog.module.js';
import { catalogEnvSchema } from './env.js';

const env = loadEnv(catalogEnvSchema);
const migrationsFolder = fileURLToPath(new URL('./infrastructure/db/migrations', import.meta.url));

await bootstrapGrpcService({
  module: CatalogModule.forRoot(env),
  protoFiles: [protoFile('catalog')],
  protoPackages: ['ticketing.catalog.v1'],
  migrate: () => runMigrations(env.DATABASE_URL, migrationsFolder),
});
