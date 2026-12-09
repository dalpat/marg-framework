import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const margSource = fileURLToPath(new URL('./packages/marg/src', import.meta.url))

export default defineConfig({
  resolve: {
    // Tests (and their fixture apps) import `marg/http`, … from the TypeScript source, so one copy
    // of each part is loaded and no build is needed first.
    alias: [{ find: /^marg\/(.+)$/, replacement: `${margSource}/$1/index.ts` }],
  },
  test: {
    include: ['packages/*/tests/**/*.test.ts'],
  },
})
