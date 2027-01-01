import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Shared by every workspace: run with `vitest run --config ../../vitest.config.ts` from the package dir.
// INT=1 switches to the integration suite.
const integration = process.env.INT === '1';

export default defineConfig({
  test: {
    globals: true,
    include: [integration ? 'src/**/*.int-spec.ts' : 'src/**/*.spec.{ts,tsx}'],
    testTimeout: integration ? 120_000 : 5_000,
    hookTimeout: integration ? 120_000 : 10_000,
  },
  // SWC emits the decorator metadata Nest needs; esbuild does not. The automatic JSX runtime serves web's .tsx specs.
  plugins: [swc.vite({ module: { type: 'es6' }, jsc: { transform: { react: { runtime: 'automatic' } } } })],
});
