/**
 * marg/testing and errors (fixtures/errors-app): `app.fakeErrors()` records reported errors
 * instead of running the reporters; `assertReported()` and `assertNothingReported()` check them,
 * and their failure messages list what was reported.
 */
import { join } from 'node:path'
import { expect, test } from '../src/testing/index.js'
import {
  DailyQuotaExceeded,
  QuotaExceeded,
  reports,
} from './fixtures/errors-app/src/errors/errors.js'

test.override({ appFolder: join(import.meta.dirname, 'fixtures/errors-app') })

async function failure(check: () => unknown): Promise<string> {
  try {
    await check()
  } catch (error) {
    return (error as Error).message
  }
  throw new Error('Expected the check to fail, but it passed.')
}

test('fakeErrors(): reported errors are recorded; the hooks do not run', async ({ app }) => {
  reports.length = 0
  app.fakeErrors()
  ;(await app.getJson('/api/quota')).assertStatus(409)
  expect(reports).toEqual([])
  app.assertReported(QuotaExceeded)
  app.assertReported(Error)
  app.assertReported((error) => error instanceof QuotaExceeded && error.limit === 25)
})

test('dontReport and HTTP errors below 500 are not recorded', async ({ app }) => {
  app.fakeErrors()
  await app.getJson('/api/daily-quota')
  await app.getJson('/api/bad-request')
  await app.getJson('/api/nothing-here')
  app.assertNothingReported()
  expect(await failure(() => app.assertReported(DailyQuotaExceeded))).toBe(
    'Expected DailyQuotaExceeded to be reported, but nothing was reported.',
  )
})

test('failure messages list what was reported', async ({ app }) => {
  app.fakeErrors()
  await app.getJson('/api/plain')
  await app.getJson('/api/quota')
  const listed =
    'Reported:\n  Error: Kaboom at /srv/secret\n  QuotaExceeded: The quota of 25 is used up.'
  expect(await failure(() => app.assertReported(DailyQuotaExceeded))).toBe(
    `Expected DailyQuotaExceeded to be reported, but it was not.\n${listed}`,
  )
  expect(await failure(() => app.assertReported(() => false))).toBe(
    `Expected an error that passes the check to be reported, but none was.\n${listed}`,
  )
  expect(await failure(() => app.assertNothingReported())).toBe(
    `Expected nothing to be reported, but 2 errors were.\n${listed}`,
  )
})

test('assertNotReported(): a class or a check', async ({ app }) => {
  app.fakeErrors()
  await app.getJson('/api/plain')
  app.assertNotReported(QuotaExceeded)
  app.assertNotReported((error) => error instanceof QuotaExceeded)
  expect(await failure(() => app.assertNotReported(Error))).toBe(
    'Expected Error not to be reported, but it was.\nReported:\n  Error: Kaboom at /srv/secret',
  )
  expect(await failure(() => app.assertNotReported(() => true))).toBe(
    'Expected no error that passes the check to be reported, but one was.\n' +
      'Reported:\n  Error: Kaboom at /srv/secret',
  )
})

test('a failed check on a 500 still shows the error, with fakeErrors()', async ({ app }) => {
  app.fakeErrors()
  const response = await app.getJson('/api/plain')
  const message = await failure(() => response.assertOk())
  expect(message).toContain('Kaboom at /srv/secret')
  expect(message).toContain('ErrorController.plain')
})

test('errors an app filter answers are recorded too', async ({ app }) => {
  app.fakeErrors()
  await app.getJson('/api/caught/guarded')
  app.assertReported((error) => error instanceof Error && error.message === 'The guard broke')
})

test('the checks need fakeErrors() first', async ({ app }) => {
  expect(await failure(() => app.assertNothingReported())).toBe(
    'Call app.fakeErrors() before app.assertNothingReported().',
  )
})
