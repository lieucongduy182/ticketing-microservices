/**
 * Starts OpenTelemetry. Load it with `node --import @ticketing/platform/instrument dist/main.js`:
 * under ESM a plain first import in main.ts runs too late to patch Nest, gRPC and pg.
 */
import { register } from 'node:module';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTEL_SDK_KEY } from './telemetry.js';

register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);

const sdk = new NodeSDK({
  traceExporter: new OTLPTraceExporter(),
  instrumentations: [
    getNodeAutoInstrumentations({
      '@opentelemetry/instrumentation-fs': { enabled: false },
      // Trace ids are added by the logger's mixin in PlatformModule.
      '@opentelemetry/instrumentation-pino': { enabled: false },
    }),
  ],
});
sdk.start();
// Flushed by PlatformModule on Nest shutdown; a signal listener here would break Nest's own re-kill.
(globalThis as Record<symbol, unknown>)[OTEL_SDK_KEY] = sdk;
