import { defineConfig } from 'vitest/config'

// `marg test` runs the tests in tests/ with Vitest.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Marg loads your app (controllers, models, …) inside the tests: Vitest must load Marg too.
    server: { deps: { inline: ['marg'] } },
  },
})
