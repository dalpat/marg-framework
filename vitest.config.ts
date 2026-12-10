import { fileURLToPath } from 'node:url'
import { configDefaults, defineConfig } from 'vitest/config'

const margSource = fileURLToPath(new URL('./packages/marg/src', import.meta.url))

/** Timing tests (type-check speed): they run alone, after the rest, so a busy machine can't slow them. */
const timingTests = 'packages/*/tests/**/*-speed.test.ts'

export default defineConfig({
  resolve: {
    // Tests (and their fixture apps) import `marg/http`, … from the TypeScript source, so one copy
    // of each part is loaded and no build is needed first.
    alias: [{ find: /^marg\/(.+)$/, replacement: `${margSource}/$1/index.ts` }],
  },
  test: {
    // Many tests start real processes (tsc, vite build, marg serve). When they run at the same time
    // on a busy machine, 5 seconds is not enough.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'marg',
          include: ['packages/*/tests/**/*.test.ts'],
          exclude: [...configDefaults.exclude, timingTests],
        },
      },
      {
        extends: true,
        test: { name: 'timing', include: [timingTests], sequence: { groupOrder: 1 } },
      },
    ],
  },
})
