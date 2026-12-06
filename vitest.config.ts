import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url))

// Plain Vitest, no Nuxt runtime: tests import modules directly, so code under
// test must import what it uses (h3, vue, drizzle) instead of relying on
// auto-imports. The aliases mirror nuxt.config.ts.
export default defineConfig({
  resolve: {
    alias: {
      '~~': fromRoot('./'),
      '@@': fromRoot('./'),
      '~': fromRoot('./app'),
      '@': fromRoot('./app'),
      '#db': fromRoot('./server/db'),
      '#server-utils': fromRoot('./server/utils'),
      '#validation': fromRoot('./server/validation'),
      '#shared': fromRoot('./shared'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // A cold first import (nuxt.config.ts in a beforeAll, drizzle, vueuse) can
    // pass the 5 s / 10 s defaults on a busy machine, e.g. at the end of
    // `pnpm verify` right after the typechecks. A hook that times out marks the
    // whole file failed and its tests skipped.
    testTimeout: 20_000,
    hookTimeout: 30_000,
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
  },
})
