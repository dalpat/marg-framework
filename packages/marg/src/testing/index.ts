/**
 * marg/testing: Vitest's `test`, with an `app` for each test (like Laravel's feature tests).
 *
 * ```ts
 * import { test } from 'marg/testing'
 *
 * test('the home page works', async ({ app }) => {
 *   const response = await app.getJson('/api/hello')
 *   response.assertOk().assertJson({ message: 'Hello from Marg' })
 * })
 * ```
 */
// First, before anything that imports Nest: a linked Marg uses the app's packages.
import '../core/app-packages.js'
import { test as vitestTest } from 'vitest'
// `User.factory()` works in tests even when the test file imports only a model.
import '../orm/factory.js'
import { findTestAppFolder } from './environment.js'
import { TestApp } from './test-app.js'

export { describe, expect, vi } from 'vitest'
export type { Duration, TestRow, TestTable } from './test-app.js'
export { TestApp } from './test-app.js'
export type { ModelWithId, RequestHeaders } from './test-client.js'
export { TestClient } from './test-client.js'
export type { JsonExpectation } from './test-response.js'
export { TestResponse } from './test-response.js'

/** What each test gets, next to Vitest's own context. */
export interface TestFixtures {
  /**
   * The app, started for this test only: its own database transaction (undone afterwards), cache,
   * sessions and clock. Requests go through it like a browser: `await app.getJson('/api/hello')`.
   */
  app: TestApp
  /**
   * The app's folder: the nearest folder above the test file with `bootstrap/app.ts`. Another one:
   * `test.override({ appFolder: '/path/to/app' })`.
   */
  appFolder: string
}

/**
 * Vitest's `test`, plus an `app` for each test that asks for it. A test that does not use `app`
 * (a unit test) starts nothing.
 */
export const test = vitestTest.extend<TestFixtures>({
  appFolder: async ({ task }, use) => {
    await use(findTestAppFolder(task.file.filepath))
  },
  app: async ({ appFolder }, use) => {
    // Inside Vite, modules have `import.meta.env`. Without it, Node loads Marg (and then the app's
    // TypeScript files) itself, and fails on decorators with an unclear error.
    if ((import.meta as { env?: unknown }).env === undefined) {
      throw new Error(
        "Vitest must load marg itself: add `server: { deps: { inline: ['marg'] } }` to `test` " +
          'in vitest.config.ts (a new app has it).',
      )
    }
    const app = await TestApp.start(appFolder)
    try {
      await use(app)
    } finally {
      await app.close()
    }
  },
})
