import { createServer, type Server } from 'node:net'
import { join } from 'node:path'
import { ConfigService } from '@nestjs/config'
import { afterAll, afterEach, beforeAll, expect, expectTypeOf, test, vi } from 'vitest'
import { ConfigError, loadConfig } from '../src/core/config.js'
import { Config, type RunningApp, startApp } from '../src/core/index.js'

const fixtures = join(import.meta.dirname, 'fixtures')
const fixtureApp = join(fixtures, 'app/bootstrap/app.ts')
const quietly = { port: 0, logs: false } as const

let app: RunningApp

beforeAll(async () => {
  // A real environment variable wins over the value in the fixture's .env (APP_ENV=testing).
  vi.stubEnv('APP_ENV', 'staging')
  app = await startApp(fixtureApp, quietly)
})

afterAll(async () => {
  await app.close()
})

afterEach(() => {
  // Undo the env changes of single tests, but keep APP_ENV for the app started in beforeAll.
  vi.unstubAllEnvs()
  vi.stubEnv('APP_ENV', 'staging')
})

test('Config reads every config file, with values from .env', () => {
  expect(Config.app).toEqual({
    name: 'Fixture App',
    env: 'staging',
    debug: true,
    port: 3000,
    url: 'http://localhost:3000',
    timezone: 'UTC',
    trustedProxies: [],
    trustedHosts: [],
  })
  expect(Config.services).toEqual({
    stripe: { key: 'sk_test_fixture', timeoutSeconds: 2.5, webhookSecret: undefined },
    cors: { origins: ['a.test', 'b.test'] },
  })
})

test('a real environment variable wins over .env', () => {
  expect(Config.app.env).toBe('staging')
})

test('Config is fully typed: a typo in a key is a TypeScript error', () => {
  // `pnpm test` type-checks this file first (tsc): each expect-error below fails that check if
  // the line stops being an error.
  expectTypeOf(Config.app.name).toEqualTypeOf<string>()
  expectTypeOf(Config.app.debug).toEqualTypeOf<boolean>()
  expectTypeOf(Config.services.stripe.webhookSecret).toEqualTypeOf<string | undefined>()
  expectTypeOf(Config.services.cors.origins).toEqualTypeOf<readonly string[]>()

  const readWithTypo = () => {
    // @ts-expect-error 'nmae' is not in config/app.ts
    return Config.app.nmae
  }
  expect(readWithTypo).toBeTypeOf('function')
})

test('Config is read-only', () => {
  expect(Object.isFrozen(Config.app)).toBe(true)
  expect(Object.isFrozen(Config.services.cors.origins)).toBe(true)
  expect(() => {
    // @ts-expect-error config values are read-only
    Config.app.name = 'Changed'
  }).toThrow(TypeError)
  expect(() => {
    // @ts-expect-error config values are read-only
    Config.services.cors.origins.push('c.test')
  }).toThrow(TypeError)
  expect(Config.app.name).toBe('Fixture App')
})

test("Nest's ConfigService sees the same values", async () => {
  const configService = app.nest.get(ConfigService)

  expect(configService.get('app.name')).toBe('Fixture App')
  expect(configService.get('services.cors.origins')).toEqual(['a.test', 'b.test'])

  const response = await fetch(`${app.url}/api/config`)
  expect(await response.json()).toEqual({
    name: 'Fixture App',
    nestName: 'Fixture App',
    nestStripeKey: 'sk_test_fixture',
  })
})

test('bad or missing values stop the app with one error that lists every problem', async () => {
  vi.stubEnv('PORT', 'abc')
  vi.stubEnv('APP_DEBUG', 'maybe')
  vi.stubEnv('STRIPE_KEY', '') // an empty real variable wins over .env, and counts as missing
  vi.stubEnv('STRIPE_TIMEOUT', 'slow')

  const starting = startApp(fixtureApp, quietly)

  await expect(starting).rejects.toThrow(ConfigError)
  await expect(starting).rejects.toThrow(
    [
      'The app cannot start: the config has 4 problems.',
      "  - APP_DEBUG must be true or false, got 'maybe' (config/app.ts)",
      "  - PORT must be an integer, got 'abc' (config/app.ts)",
      '  - STRIPE_KEY is required (config/services.ts)',
      "  - STRIPE_TIMEOUT must be a number, got 'slow' (config/services.ts)",
      'Set the values in .env (or as environment variables), or fix the config files.',
    ].join('\n'),
  )
})

test('APP_URL: the default follows PORT; a value that is not an http(s) URL stops the app', async () => {
  vi.stubEnv('APP_URL', 'example.com')
  await expect(startApp(fixtureApp, quietly)).rejects.toThrow(
    `app.url (APP_URL) must be the app's address, like http://localhost:3000, got "example.com" (config/app.ts)`,
  )
  vi.stubEnv('APP_URL', '')
  vi.stubEnv('PORT', '4123')
  const started = await startApp(fixtureApp, quietly)
  try {
    expect(Config.app.url).toBe('http://localhost:4123')
  } finally {
    await started.close()
  }
  vi.stubEnv('APP_URL', 'https://blog.example.com')
  const withUrl = await startApp(fixtureApp, quietly)
  try {
    expect(Config.app.url).toBe('https://blog.example.com')
  } finally {
    await withUrl.close()
  }
})

test('APP_TIMEZONE (default UTC) and TRUSTED_PROXIES (default none) are checked at start-up', async () => {
  expect(Config.app.timezone).toBe('UTC')
  expect(Config.app.trustedProxies).toEqual([])
  vi.stubEnv('APP_TIMEZONE', 'Mars/Olympus')
  await expect(startApp(fixtureApp, quietly)).rejects.toThrow(
    "app.timezone (APP_TIMEZONE) is 'Mars/Olympus', which is not a time zone. Use a name like UTC, Europe/Berlin or Asia/Kolkata (config/app.ts)",
  )
  vi.stubEnv('APP_TIMEZONE', 'Europe/Berlin')
  vi.stubEnv('TRUSTED_PROXIES', '10.0.0.0/8, not-an-ip')
  await expect(startApp(fixtureApp, quietly)).rejects.toThrow(
    /app\.trustedProxies \(TRUSTED_PROXIES\) is "10\.0\.0\.0\/8, not-an-ip": .*Use IP addresses or ranges/,
  )
  vi.stubEnv('TRUSTED_PROXIES', '10.0.0.0/8, loopback')
  const started = await startApp(fixtureApp, quietly)
  try {
    expect(Config.app.timezone).toBe('Europe/Berlin')
    expect(Config.app.trustedProxies).toEqual(['10.0.0.0/8', 'loopback'])
  } finally {
    await started.close()
  }
})

test('the app listens on PORT from the config; the port start option overrides it', async () => {
  const port = await freePort()
  vi.stubEnv('PORT', String(port))

  const fromConfig = await startApp(fixtureApp, { logs: false })
  try {
    expect(fromConfig.url).toBe(`http://localhost:${port}`)
    expect(Config.app.port).toBe(port)

    // The port is taken now, so a second app only starts if the option wins over the config.
    const overridden = await startApp(fixtureApp, quietly)
    expect(overridden.url).not.toBe(`http://localhost:${port}`)
    await overridden.close()
  } finally {
    await fromConfig.close()
  }
})

test("without config/app.ts, Marg's defaults apply", async () => {
  for (const name of ['APP_NAME', 'APP_ENV', 'APP_DEBUG', 'PORT']) vi.stubEnv(name, '')

  const defaults = await startApp(join(fixtures, 'no-config-app/bootstrap/app.ts'), quietly)
  try {
    expect(Config.app).toEqual({
      name: 'Marg',
      env: 'production',
      debug: false,
      port: 3000,
      url: 'http://localhost:3000',
      timezone: 'UTC',
      trustedProxies: [],
      trustedHosts: [],
    })
  } finally {
    await defaults.close()
  }
  // The app from beforeAll is the one facades use again.
  expect(Config.app.name).toBe('Fixture App')
})

test('a config file that is not a defineConfig file, or not listed in config/index.ts, is reported', async () => {
  const code = { directory: join(fixtures, 'config-mistakes-app'), extension: '.ts' }

  await expect(loadConfig(code, {})).rejects.toThrow(
    [
      'The app cannot start: the config has 2 problems.',
      '  - config/queue.ts must end with `export default defineConfig((env) => ({ … }))`',
      '  - config/mail.ts is not listed in config/index.ts, so `Config.mail` has no types. ' +
        "Add this line to config/index.ts: export { default as mail } from './mail.js'",
    ].join('\n'),
  )
})

function freePort() {
  return new Promise<number>((done, fail) => {
    const server: Server = createServer()
    server.once('error', fail)
    server.listen(0, () => {
      const address = server.address()
      server.close(() => done(typeof address === 'object' && address ? address.port : 0))
    })
  })
}
