/**
 * The small parts of login: passwords, the app key, cookies, `key:generate`, the rate limiter and
 * which requests are stateful (Sanctum's stateful domains).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { appKeyProblem, generateAppKey, keyBytes } from '../src/auth/app-key.js'
import { cookieHeader, readCookies } from '../src/auth/cookies.js'
import { Hash } from '../src/auth/index.js'
import { readSessionSettings } from '../src/auth/session.js'
import { OwnSites } from '../src/auth/stateful.js'
import { MemoryStore, RateLimiterManager, Repository } from '../src/cache/index.js'
import { keyGenerate, withEnvValue } from '../src/cli/key.js'
import { TooManyRequestsException } from '../src/http/index.js'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

test('Hash: bcrypt, cost 12 by default, never the same hash twice; needsRehash on another cost', async () => {
  const hashed = await Hash.make('secret')
  expect(hashed).toMatch(/^\$2b\$12\$.{53}$/)
  expect(await Hash.make('secret')).not.toBe(hashed)
  expect(await Hash.check('secret', hashed)).toBe(true)
  expect(await Hash.check('Secret', hashed)).toBe(false)
  expect(await Hash.check('secret', null)).toBe(false)
  expect(await Hash.check('secret', 'not a hash')).toBe(false)
  // Hashes made by Laravel (`$2y$`) work too.
  expect(
    await Hash.check('password', '$2y$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2.uheWG/igi'),
  ).toBe(true)
  expect(Hash.needsRehash(hashed)).toBe(false)
  expect(Hash.needsRehash('$2y$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2.uheWG/igi')).toBe(
    true,
  )
  expect(Hash.needsRehash('plain text')).toBe(true)
})

test('the app key: base64 and 32 bytes, like Laravel; clear problems when missing or short', () => {
  const key = generateAppKey()
  expect(key).toMatch(/^base64:[A-Za-z0-9+/]{43}=$/)
  expect(keyBytes(key)).toHaveLength(32)
  expect(appKeyProblem(key)).toBeUndefined()
  expect(appKeyProblem(undefined)).toBe(
    'APP_KEY is not set. Sessions sign their cookies with it. Run: marg key:generate',
  )
  expect(appKeyProblem('base64:c2hvcnQ=')).toBe(
    'APP_KEY is too short: it needs 32 bytes. Run: marg key:generate',
  )
})

test('cookies: read from the Cookie header, written as Set-Cookie', () => {
  expect(readCookies('a=1; b=hello%20world; c="quoted"; a=2')).toEqual(
    new Map([
      ['a', '1'],
      ['b', 'hello world'],
      ['c', 'quoted'],
    ]),
  )
  const header = cookieHeader('XSRF-TOKEN', 'a b', {
    httpOnly: false,
    secure: true,
    sameSite: 'lax',
    maxAge: 60,
  })
  expect(header).toMatch(
    /^XSRF-TOKEN=a%20b; Path=\/; Max-Age=60; Expires=.+ GMT; Secure; SameSite=Lax$/,
  )
  expect(
    cookieHeader('s', '', { httpOnly: true, secure: false, sameSite: 'none', maxAge: 0 }),
  ).toContain('Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=None')
})

test('marg key:generate sets APP_KEY in .env; refuses in production without --force', () => {
  const folder = mkdtempSync(join(tmpdir(), 'marg-key-'))
  const log: string[] = []
  try {
    expect(() => keyGenerate({ appFolder: folder, log: (line) => log.push(line) })).toThrow(
      'There is no .env file here.',
    )
    writeFileSync(join(folder, '.env'), 'APP_NAME=Marg\nAPP_ENV=local\nAPP_KEY=\nPORT=3000\n')
    expect(keyGenerate({ appFolder: folder, log: (line) => log.push(line) })).toBe(0)
    const first = readFileSync(join(folder, '.env'), 'utf8')
    expect(first).toMatch(/^APP_NAME=Marg\nAPP_ENV=local\nAPP_KEY=base64:\S{44}\nPORT=3000\n$/)
    expect(log).toEqual(['Application key set successfully.'])

    vi.stubEnv('APP_ENV', 'production')
    expect(keyGenerate({ appFolder: folder, log: (line) => log.push(line) })).toBe(1)
    expect(readFileSync(join(folder, '.env'), 'utf8')).toBe(first)
    expect(keyGenerate({ appFolder: folder, force: true, log: () => {} })).toBe(0)
    expect(readFileSync(join(folder, '.env'), 'utf8')).not.toBe(first)

    const shown: string[] = []
    expect(keyGenerate({ appFolder: folder, show: true, log: (line) => shown.push(line) })).toBe(0)
    expect(shown[0]).toMatch(/^base64:/)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  expect(withEnvValue('APP_NAME=x\nPORT=1\n', 'APP_KEY', 'k')).toBe(
    'APP_NAME=x\nAPP_KEY=k\nPORT=1\n',
  )
  expect(withEnvValue('PORT=1\n', 'APP_KEY', 'k$1')).toBe('APP_KEY=k$1\nPORT=1\n')
})

test('RateLimiter: counts per key in a window; tooManyAttempts, availableIn, remaining, clear', async () => {
  vi.useFakeTimers({ now: new Date('2026-12-10T10:00:00Z') })
  const limiter = new RateLimiterManager(new Repository(new MemoryStore()))
  const key = 'login:asha@example.com|127.0.0.1'
  expect(await limiter.tooManyAttempts(key, 2)).toBe(false)
  expect(await limiter.hit(key)).toBe(1)
  vi.advanceTimersByTime(20_000)
  expect(await limiter.hit(key)).toBe(2)
  expect(await limiter.tooManyAttempts(key, 2)).toBe(true)
  expect(await limiter.remaining(key, 5)).toBe(3)
  expect(await limiter.availableIn(key)).toBe(40) // the window started at the first hit
  expect(await limiter.tooManyAttempts('login:other', 2)).toBe(false)

  vi.advanceTimersByTime(40_000)
  expect(await limiter.tooManyAttempts(key, 2)).toBe(false)
  expect(await limiter.hit(key, 10)).toBe(1)
  await limiter.clear(key)
  expect(await limiter.attempts(key)).toBe(0)
  await expect(limiter.hit(key, 0)).rejects.toThrow(
    'decaySeconds must be a whole number of 1 or more',
  )
})

test('TooManyRequestsException: 429 with the message and Retry-After', () => {
  const error = new TooManyRequestsException('Slow down.', 41.2)
  expect(error.getStatus()).toBe(429)
  expect(error.getResponse()).toEqual({ message: 'Slow down.' })
  expect(error.headers).toEqual({ 'Retry-After': '42' })
})

test('stateful requests: web routes always; /api only from the own sites (APP_URL, localhost on PORT, STATEFUL_DOMAINS, the same host)', () => {
  const sites = new OwnSites('https://Example.com', 3000, [
    'app.example.com',
    'https://admin.example.com:8443/',
    ' ',
  ])
  expect(sites.list()).toEqual([
    'example.com',
    'localhost:3000',
    '127.0.0.1:3000',
    '[::1]:3000',
    'app.example.com',
    'admin.example.com:8443',
  ])
  const check = (url: string, headers: Record<string, string> = {}) =>
    sites.isStateful({ originalUrl: url, headers })

  // Web routes (outside /api): always, whoever asks.
  expect(check('/dashboard')).toBe(true)
  expect(check('/apiary', { origin: 'https://evil.example' })).toBe(true)
  // /api with no Origin, Referer or Sec-Fetch-Site (curl, Insomnia, Postman, a mobile app): no.
  expect(check('/api/user')).toBe(false)
  expect(check('/API/user?x=1')).toBe(false)
  expect(check('/api')).toBe(false)
  // Origin first.
  expect(check('/api/user', { origin: 'https://example.com' })).toBe(true)
  expect(check('/api/user', { origin: 'http://example.com' })).toBe(true) // the scheme is not checked, like Sanctum
  expect(check('/api/user', { origin: 'https://app.example.com' })).toBe(true)
  expect(check('/api/user', { origin: 'https://admin.example.com:8443' })).toBe(true)
  expect(check('/api/user', { origin: 'https://admin.example.com' })).toBe(false)
  expect(check('/api/user', { origin: 'http://localhost:3000' })).toBe(true)
  expect(check('/api/user', { origin: 'http://127.0.0.1:3000' })).toBe(true)
  expect(check('/api/user', { origin: 'http://[::1]:3000' })).toBe(true)
  expect(check('/api/user', { origin: 'http://localhost:5173' })).toBe(false)
  expect(check('/api/user', { origin: 'https://evil.example' })).toBe(false)
  expect(check('/api/user', { origin: 'https://example.com.evil.example' })).toBe(false)
  expect(check('/api/user', { origin: 'null' })).toBe(false)
  expect(
    check('/api/user', { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' }),
  ).toBe(false)
  // The same host as the request (the Host header): same origin, wherever the app runs.
  expect(check('/api/user', { origin: 'http://myapp.test:9000', host: 'myapp.test:9000' })).toBe(
    true,
  )
  expect(check('/api/user', { origin: 'https://myapp.test', host: 'myapp.test:443' })).toBe(true)
  expect(check('/api/user', { origin: 'https://evil.example', host: 'myapp.test' })).toBe(false)
  // No Origin: the Referer.
  expect(check('/api/user', { referer: 'https://example.com/posts?page=2' })).toBe(true)
  expect(check('/api/user', { referer: 'https://evil.example/' })).toBe(false)
  expect(check('/api/user', { referer: 'not a url' })).toBe(false)
  // Neither: Sec-Fetch-Site `same-origin` (a fetch) or `none` (the address bar).
  expect(check('/api/user', { 'sec-fetch-site': 'same-origin' })).toBe(true)
  expect(check('/api/user', { 'sec-fetch-site': 'none' })).toBe(true)
  expect(check('/api/user', { 'sec-fetch-site': 'same-site' })).toBe(false)
  expect(check('/api/user', { 'sec-fetch-site': 'cross-site' })).toBe(false)
})

test('session.statefulDomains: a list (or a comma list) of hosts', () => {
  const problems: string[] = []
  expect(readSessionSettings({}, problems).statefulDomains).toEqual([])
  expect(
    readSessionSettings({ statefulDomains: 'a.example.com, localhost:5173,' }, problems)
      .statefulDomains,
  ).toEqual(['a.example.com', 'localhost:5173'])
  expect(problems).toEqual([])
  readSessionSettings({ statefulDomains: 5 }, problems)
  expect(problems).toEqual([
    "session.statefulDomains (STATEFUL_DOMAINS) must be a list of hosts, like ['app.example.com', 'localhost:5173'], got 5 (config/session.ts)",
  ])
})
