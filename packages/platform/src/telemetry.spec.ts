import { PlatformModule } from './platform.module.js';
import { OTEL_SDK_KEY, shutdownTelemetry } from './telemetry.js';

const slot = globalThis as Record<symbol, unknown>;

describe('shutdownTelemetry', () => {
  afterEach(() => delete slot[OTEL_SDK_KEY]);

  it('is a no-op when instrument was not preloaded', async () => {
    await expect(shutdownTelemetry()).resolves.toBeUndefined();
  });

  it('shuts down the SDK that instrument registered', async () => {
    const sdk = { shutdown: vi.fn().mockResolvedValue(undefined) };
    slot[OTEL_SDK_KEY] = sdk;
    await shutdownTelemetry();
    expect(sdk.shutdown).toHaveBeenCalledOnce();
  });

  it('runs when the Nest app shuts down', async () => {
    const sdk = { shutdown: vi.fn().mockResolvedValue(undefined) };
    slot[OTEL_SDK_KEY] = sdk;
    await new PlatformModule().onApplicationShutdown();
    expect(sdk.shutdown).toHaveBeenCalledOnce();
  });
});
