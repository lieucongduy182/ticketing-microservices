import { type DynamicModule, type INestApplication, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { type MicroserviceOptions, Transport } from '@nestjs/microservices';
import { GRPC_LOADER_OPTIONS } from '@ticketing/contracts';
import cookieParser from 'cookie-parser';
import { Logger } from 'nestjs-pino';
import type { BaseEnv } from './env.js';
import { DomainToRpcExceptionFilter } from './errors/domain-to-rpc.filter.js';
import { RpcToHttpExceptionFilter } from './errors/rpc-to-http.filter.js';
import { ENV } from './platform.module.js';

async function createApp(module: Type | DynamicModule): Promise<{ app: INestApplication; env: BaseEnv }> {
  const app = await NestFactory.create(module, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  return { app, env: app.get<BaseEnv>(ENV) };
}

/** gRPC service: runs migrations, then serves gRPC on GRPC_PORT and HTTP (health, JWKS) on HTTP_PORT. */
export async function bootstrapGrpcService(opts: {
  module: Type | DynamicModule;
  protoFiles: string[];
  protoPackages: string[];
  migrate?: () => Promise<void>;
}): Promise<INestApplication> {
  await opts.migrate?.();
  const { app, env } = await createApp(opts.module);
  if (env.GRPC_PORT === undefined) throw new Error('GRPC_PORT is required for a gRPC service');

  const grpc = app.connectMicroservice<MicroserviceOptions>(
    {
      transport: Transport.GRPC,
      options: {
        package: opts.protoPackages,
        protoPath: opts.protoFiles,
        url: `0.0.0.0:${env.GRPC_PORT}`,
        loader: GRPC_LOADER_OPTIONS,
      },
    },
    // Deferred so the filter below is registered before the gRPC handlers are.
    { deferInitialization: true },
  );
  grpc.useGlobalFilters(new DomainToRpcExceptionFilter());

  await app.startAllMicroservices();
  await app.listen(env.HTTP_PORT);
  app.get(Logger).log(`gRPC listening on ${env.GRPC_PORT}, HTTP on ${env.HTTP_PORT}`, 'Bootstrap');
  return app;
}

/** HTTP edge service (gateway): cookies, credentialed CORS, gRPC errors mapped to HTTP. */
export async function bootstrapHttpService(opts: {
  module: Type | DynamicModule;
  corsOrigins: string[];
}): Promise<INestApplication> {
  const { app, env } = await createApp(opts.module);
  // Express's automatic weak ETags would leak onto no-store responses; routes that want an ETag set their own.
  (app.getHttpAdapter().getInstance() as { set(k: string, v: unknown): void }).set('etag', false);
  app.use(cookieParser());
  app.enableCors({ origin: opts.corsOrigins, credentials: true });
  app.useGlobalFilters(new RpcToHttpExceptionFilter());
  await app.listen(env.HTTP_PORT);
  return app;
}
