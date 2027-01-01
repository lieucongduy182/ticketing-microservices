import type { IncomingMessage } from 'node:http';
import { trace } from '@opentelemetry/api';
import type { Options } from 'pino-http';

const traceIds = () => {
  const ctx = trace.getActiveSpan()?.spanContext();
  return ctx ? { trace_id: ctx.traceId, span_id: ctx.spanId } : {};
};

export const pinoHttpOptions = (level: string): Options => ({
  level,
  mixin: traceIds,
  // These headers carry the access JWT and the refresh token.
  redact: {
    paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
    censor: '[REDACTED]',
  },
  autoLogging: { ignore: (req: IncomingMessage) => req.url === '/healthz' },
});
