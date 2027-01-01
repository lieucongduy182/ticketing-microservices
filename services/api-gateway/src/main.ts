import 'reflect-metadata';
import { bootstrapHttpService, loadEnv } from '@ticketing/platform';
import { AppModule } from './app.module.js';
import { gatewayEnvSchema } from './env.js';

const env = loadEnv(gatewayEnvSchema);

await bootstrapHttpService({ module: AppModule.forRoot(env), corsOrigins: env.CORS_ORIGINS });
