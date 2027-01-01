import type { NextConfig } from 'next';

const config: NextConfig = {
  output: 'standalone',
  // Trace from the monorepo root so the standalone output includes hoisted workspace dependencies.
  outputFileTracingRoot: new URL('../..', import.meta.url).pathname,
};

export default config;
