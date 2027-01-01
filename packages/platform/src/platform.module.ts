import { type DynamicModule, Module, type OnApplicationShutdown } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import type { BaseEnv } from './env.js';
import { HealthController } from './health.controller.js';
import { pinoHttpOptions } from './logging.js';
import { shutdownTelemetry } from './telemetry.js';

/** Injection token for the parsed env: `@Inject(ENV) env: MyEnv`. */
export const ENV = Symbol('ENV');

@Module({})
export class PlatformModule implements OnApplicationShutdown {
  static forRoot<S extends BaseEnv>(opts: { env: S }): DynamicModule {
    return {
      module: PlatformModule,
      global: true,
      imports: [LoggerModule.forRoot({ pinoHttp: pinoHttpOptions(opts.env.LOG_LEVEL) })],
      controllers: [HealthController],
      providers: [{ provide: ENV, useValue: opts.env }],
      exports: [ENV],
    };
  }

  onApplicationShutdown(): Promise<void> {
    return shutdownTelemetry();
  }
}
