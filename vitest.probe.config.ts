import { defineConfig } from 'vitest/config'

/**
 * The unit tests' config, with the console left alone: vitest intercepts console output by default and
 * reports it only when a test fails, which hides a probe's first run. `pnpm test:probe <file>` uses this
 * config, so what a probe logs is printed as it happens.
 */
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    include: ['src/**/*.test.ts', 'scripts/**/*.test.mjs', 'desktop/**/*.test.mjs', 'services/**/*.test.mjs'],
    hookTimeout: 30000,
    silent: false,
    disableConsoleIntercept: true,
    reporters: ['verbose'],
  },
})
