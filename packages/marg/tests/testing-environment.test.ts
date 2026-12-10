/**
 * The test settings (marg/testing): `.env.testing` instead of `.env` (like Laravel), the test
 * defaults (APP_ENV=testing, memory cache and sessions, fast bcrypt), and real environment
 * variables winning over both. Its own file: it changes `process.env` of this worker.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test, vi } from 'vitest'
import { findTestAppFolder, prepareEnvironment } from '../src/testing/environment.js'

const folders: string[] = []

afterAll(() => {
  vi.unstubAllEnvs()
  for (const folder of folders) rmSync(folder, { recursive: true, force: true })
})

function appFolder(files: Record<string, string>) {
  const folder = mkdtempSync(join(tmpdir(), 'marg-testing-env-'))
  folders.push(folder)
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text)
  return folder
}

test('.env.testing is read instead of .env; real variables win; logs stay quiet', () => {
  vi.stubEnv('SESSION_DRIVER', 'database')
  for (const name of ['APP_ENV', 'CACHE_STORE', 'BCRYPT_ROUNDS', 'APP_KEY', 'LOG_LEVEL']) {
    vi.stubEnv(name, undefined)
  }
  vi.stubEnv('MARG_ENV_ONLY', undefined)
  vi.stubEnv('MARG_TESTING_ONLY', undefined)

  const folder = appFolder({
    'package.json': '{}',
    '.env': 'MARG_ENV_ONLY=yes\nCACHE_STORE=database\n',
    '.env.testing': 'MARG_TESTING_ONLY=yes\nCACHE_STORE=redis\n',
  })
  const result = prepareEnvironment(folder)

  expect(result).toEqual({ skipEnvFile: true, quietLogs: true })
  expect(process.env.MARG_TESTING_ONLY).toBe('yes')
  expect(process.env.MARG_ENV_ONLY).toBeUndefined()
  expect(process.env.CACHE_STORE).toBe('redis') // .env.testing wins over the test default
  expect(process.env.SESSION_DRIVER).toBe('database') // a real variable wins
  expect(process.env.APP_ENV).toBe('testing')
  expect(process.env.BCRYPT_ROUNDS).toBe('4')
  expect(process.env.APP_KEY).toMatch(/^base64:/)
})

test('without .env.testing, .env fills in what the test defaults leave', () => {
  const folder = appFolder({
    'package.json': '{}',
    '.env': 'MARG_ENV_ONLY=yes\nAPP_ENV=local\nLOG_LEVEL=debug\n',
  })
  const result = prepareEnvironment(folder)

  expect(result).toEqual({ skipEnvFile: false, quietLogs: true })
  expect(process.env.MARG_ENV_ONLY).toBe('yes')
  expect(process.env.APP_ENV).toBe('testing')
})

test('LOG_LEVEL in .env.testing turns the logs on', () => {
  const folder = appFolder({ 'package.json': '{}', '.env.testing': 'LOG_LEVEL=debug\n' })
  expect(prepareEnvironment(folder).quietLogs).toBe(false)
})

test('the app of a test file: the nearest folder above it with bootstrap/app.ts', () => {
  const fixture = join(import.meta.dirname, 'fixtures/testing-app')
  expect(findTestAppFolder(join(fixture, 'tests/feature/posts.test.ts'))).toBe(fixture)
  expect(() => findTestAppFolder('/nowhere/tests/x.test.ts')).toThrow(
    'marg/testing cannot find the app of /nowhere/tests/x.test.ts',
  )
})
