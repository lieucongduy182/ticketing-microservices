import { type DynamicModule, Module } from '@nestjs/common';
import { trace } from '@opentelemetry/api';
import { LoggerModule } from 'nestjs-pino';
import type { BaseEnv } from './env.js';
import { HealthController } from './health.controller.js';

/** Injection token for the parsed env: `@Inject(ENV) env: MyEnv`. */
export const ENV = Symbol('ENV');

const traceIds = () => {
  const ctx = trace.getActiveSpan()?.spanContext();
  return ctx ? { trace_id: ctx.traceId, span_id: ctx.spanId } : {};
};

@Module({})
export class PlatformModule {
  static forRoot<S extends BaseEnv>(opts: { env: S }): DynamicModule {
    return {
      module: PlatformModule,
      global: true,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            level: opts.env.LOG_LEVEL,
            mixin: traceIds,
            autoLogging: { ignore: (req) => req.url === '/healthz' },
          },
        }),
      ],
      controllers: [HealthController],
      providers: [{ provide: ENV, useValue: opts.env }],
      exports: [ENV],
    };
  }
}
