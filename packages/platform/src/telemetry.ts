/** Where `instrument` publishes its NodeSDK, so PlatformModule can flush it on Nest shutdown. */
export const OTEL_SDK_KEY = Symbol.for('ticketing.otel.sdk');

interface ShutdownableSdk {
  shutdown(): Promise<void>;
}

/** Flushes and stops the SDK; a no-op when `instrument` was not preloaded (tests). */
export async function shutdownTelemetry(): Promise<void> {
  const sdk = (globalThis as Record<symbol, ShutdownableSdk | undefined>)[OTEL_SDK_KEY];
  await sdk?.shutdown();
}
