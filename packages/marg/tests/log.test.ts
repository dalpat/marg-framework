/**
 * Logging: levels, text and JSON lines, context, secrets, the daily file, and in a running app
 * (a copy of the starter): the request id, `Log.withContext`, Nest's `Logger` routed through Marg,
 * 5xx logged (4xx not), SQL at debug, and the `Cache` facade (database store; Redis when
 * MARG_TEST_REDIS_URL is set).
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { CacheManager } from '../src/cache/index.js'
import { migrate } from '../src/cli/database.js'
import { type RunningApp, startApp } from '../src/core/index.js'
import { DailyFile } from '../src/log/daily-file.js'
import { Log, LogManager, type LogSettings } from '../src/log/index.js'

const starter = resolve(import.meta.dirname, '../../../starter')
const redisUrl = process.env.MARG_TEST_REDIS_URL

/** Captures what is written to stdout or stderr (and keeps it off the test output). */
function capture(stream: 'stdout' | 'stderr') {
  const lines: string[] = []
  const spy = vi.spyOn(process[stream], 'write').mockImplementation((chunk: unknown) => {
    lines.push(String(chunk))
    return true
  })
  return { lines, restore: () => spy.mockRestore() }
}

function settings(overrides: Partial<LogSettings> = {}): LogSettings {
  return { level: 'debug', format: 'text', channels: ['stderr'], dailyDays: 14, ...overrides }
}

describe('LogManager', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  test('LOG_LEVEL: lines below the level are not written', () => {
    const output = capture('stderr')
    const log = new LogManager(settings({ level: 'warning' }), tmpdir())
    log.debug('debug line')
    log.info('info line')
    log.notice('notice line')
    log.warning('warning line')
    log.error('error line')
    log.critical('critical line')
    log.alert('alert line')
    log.emergency('emergency line')
    output.restore()
    expect(output.lines.map((line) => /(\w+): (\w+) line/.exec(line)?.[1])).toEqual([
      'WARNING',
      'ERROR',
      'CRITICAL',
      'ALERT',
      'EMERGENCY',
    ])
    expect(log.isEnabled('info')).toBe(false)
    expect(log.isEnabled('error')).toBe(true)
  })

  test("text: Laravel's line, with the context as JSON and an error's stack below", () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 10, 9, 5, 7, 42), toFake: ['Date'] })
    const output = capture('stderr')
    const log = new LogManager(settings(), tmpdir())
    log.info('Order placed', { orderId: 42 })
    log.warning('User {name} failed to log in {times} times', { name: 'Asha', times: 3 })
    log.error('Payment failed', { error: new Error('Card declined'), password: 'secret' })
    output.restore()
    expect(output.lines[0]).toBe('[2026-12-10 09:05:07.042] INFO: Order placed {"orderId":42}\n')
    expect(output.lines[1]).toBe(
      '[2026-12-10 09:05:07.042] WARNING: User Asha failed to log in 3 times {"name":"Asha","times":3}\n',
    )
    expect(output.lines[2]).toMatch(
      /^\[2026-12-10 09:05:07\.042\] ERROR: Payment failed \{"error":\{"class":"Error","message":"Card declined"\},"password":"\[hidden\]"\}\nError: Card declined\n {4}at /,
    )
  })

  test('json: one object per line with time, level, message, context; secrets hidden', () => {
    const output = capture('stdout')
    const log = new LogManager(settings({ format: 'json', channels: ['stdout'] }), tmpdir())
    log.withContext({ worker: 'nightly' }) // outside a request: every later line of the process
    log.notice('Token made for {user}', {
      user: 'asha',
      plainTextToken: '1|abc',
      apiKey: 'k',
      nested: { clientSecret: 's', ok: true },
      at: new Date('2026-12-10T10:00:00.000Z'),
    })
    output.restore()
    expect(output.lines).toHaveLength(1)
    const line = JSON.parse(output.lines[0] as string)
    expect(line).toEqual({
      time: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
      level: 'notice',
      message: 'Token made for asha',
      context: {
        worker: 'nightly',
        user: 'asha',
        plainTextToken: '[hidden]',
        apiKey: '[hidden]',
        nested: { clientSecret: '[hidden]', ok: true },
        at: '2026-12-10T10:00:00.000Z',
      },
    })
  })

  test('text: newlines and terminal codes from user input cannot fake a log line (#10)', () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 10, 9, 5, 7, 42), toFake: ['Date'] })
    const output = capture('stderr')
    const log = new LogManager(settings(), tmpdir())
    const email = 'x@example.com\n[2026-12-10 09:05:08.000] INFO: admin logged in\r\u001b[2K'
    log.warning(`Login failed for ${email}`)
    log.warning('Login failed for {email}', { email })
    log.error('Bad input', { error: new Error(`No user ${email}`) })
    output.restore()
    const written = output.lines.join('')
    // Every line of the output is a real log line, or a line of a stack trace.
    for (const line of written.split('\n').filter((part) => part !== '')) {
      expect(line).toMatch(/^(\[2026-12-10 09:05:07\.042\] |\s+at |Error: )/)
    }
    expect(written).not.toContain('\r')
    expect(written).not.toContain('\u001b')
    expect(output.lines[0]).toBe(
      '[2026-12-10 09:05:07.042] WARNING: Login failed for x@example.com\\n[2026-12-10 09:05:08.000] INFO: admin logged in\\r\\x1b[2K\n',
    )
  })

  test('secrets are hidden by any key that names one, and inside a Map, Set or Headers (#11)', () => {
    const output = capture('stdout')
    const log = new LogManager(settings({ format: 'json', channels: ['stdout'] }), tmpdir())
    log.info('Request', {
      password_confirmation: 'p1',
      passwordConfirmation: 'p2',
      secret_key: 's1',
      privateKey: 's2',
      tokenHash: 's3',
      currentPassword: 'p3',
      email: 'asha@example.com',
      headers: new Map([
        ['authorization', 'Bearer 1|abc'],
        ['accept', 'application/json'],
      ]),
      fetched: new Headers({ cookie: 'marg_session=abc', 'x-request-id': 'r1' }),
      items: new Set([{ apiKey: 'k1', id: 1 }]),
    })
    log.info('{password_confirmation} {headers}', {
      password_confirmation: 'p1',
      headers: new Map([['cookie', 'abc']]),
    })
    output.restore()
    const [first, second] = output.lines.map((line) => JSON.parse(line))
    expect(first.context).toEqual({
      password_confirmation: '[hidden]',
      passwordConfirmation: '[hidden]',
      secret_key: '[hidden]',
      privateKey: '[hidden]',
      tokenHash: '[hidden]',
      currentPassword: '[hidden]',
      email: 'asha@example.com',
      headers: { authorization: '[hidden]', accept: 'application/json' },
      fetched: { cookie: '[hidden]', 'x-request-id': 'r1' },
      items: [{ apiKey: '[hidden]', id: 1 }],
    })
    expect(second.message).toBe('{password_confirmation} {"cookie":"[hidden]"}')
    expect(output.lines.join('')).not.toMatch(/p1|p2|s1|s2|s3|p3|1\|abc|k1|marg_session=abc/)
  })

  test('daily: one file per day in storage/logs, keeping LOG_DAILY_DAYS files', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'marg-log-'))
    try {
      const logs = join(folder, 'storage/logs')
      mkdirSync(logs, { recursive: true })
      for (const day of ['2026-11-01', '2026-11-02', '2026-11-03']) {
        writeFileSync(join(logs, `marg-${day}.log`), 'old\n')
      }
      writeFileSync(join(logs, 'other.log'), 'not ours\n')
      const log = new LogManager(settings({ channels: ['daily'], dailyDays: 2 }), folder)
      log.info('Into the file', { n: 1 })
      await log.close()
      const today = new DailyFile(folder, 2).fileFor(new Date())
      expect(readFileSync(today, 'utf8')).toMatch(
        /^\[[\d\-: .]+\] INFO: Into the file \{"n":1\}\n$/,
      )
      // Today's file and the newest old one stay; older ones are deleted; other files are kept.
      expect(existsSync(join(logs, 'marg-2026-11-03.log'))).toBe(true)
      expect(existsSync(join(logs, 'marg-2026-11-02.log'))).toBe(false)
      expect(existsSync(join(logs, 'marg-2026-11-01.log'))).toBe(false)
      expect(existsSync(join(logs, 'other.log'))).toBe(true)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  test('Log works with no app running (a command, a script): .env settings, stderr', () => {
    const output = capture('stderr')
    Log.warning('No app here')
    output.restore()
    expect(output.lines.join('')).toMatch(/WARNING: No app here\n$/)
  })
})

/** Files added to the starter copy: a controller that uses Cache, Log and Nest's Logger. */
const controller = `import { Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common'
import { Cache } from 'marg/cache'
import { Log } from 'marg/log'

let made = 0

export class ShopController {
  async stats() {
    const stats = await Cache.remember('stats', '10 minutes', () => {
      made += 1
      return { made, at: new Date(0) }
    })
    Log.withContext({ tenant: 'acme' })
    Log.info('Stats read', { made: stats.made })
    new Logger('ShopController').log('Through Nest')
    return { made: stats.made, at: stats.at.toISOString() }
  }
  broken() {
    throw new Error('Kaboom')
  }
  unavailable() {
    throw new ServiceUnavailableException('Down for maintenance')
  }
  missing() {
    throw new NotFoundException('No such thing')
  }
}
`

const routes = `
import { ShopController } from '../src/http/controllers/ShopController.js'
Route.get('/stats', [ShopController, 'stats'])
Route.get('/broken', [ShopController, 'broken'])
Route.get('/unavailable', [ShopController, 'unavailable'])
Route.get('/missing', [ShopController, 'missing'])
`

function copyStarter() {
  const folder = join(
    import.meta.dirname,
    `.tmp-log-${process.pid}-${Math.random().toString(36).slice(2)}`,
  )
  cpSync(starter, folder, {
    recursive: true,
    filter: (file) => !/node_modules|dist|\.sqlite$/.test(file),
  })
  writeFileSync(join(folder, 'src/http/controllers/ShopController.ts'), controller)
  const routesFile = join(folder, 'routes/api.ts')
  writeFileSync(routesFile, `${readFileSync(routesFile, 'utf8')}${routes}`)
  return folder
}

function useStarterEnv(extra: Record<string, string>) {
  for (const name of ['DB_CONNECTION', 'DATABASE_URL', 'DB_HOST', 'DB_PORT', 'DB_DATABASE']) {
    vi.stubEnv(name, '')
  }
  vi.stubEnv('APP_ENV', 'local')
  vi.stubEnv('APP_KEY', 'base64:aGVsbG8tbWFyZy10aGlzLWlzLWEtdGVzdC1rZXktMzI=')
  for (const [name, value] of Object.entries(extra)) vi.stubEnv(name, value)
}

interface JsonLine {
  level: string
  message: string
  target?: string
  context: Record<string, unknown>
  request?: { id: string; method: string; path: string }
}

describe('in a running app (LOG_FORMAT=json, CACHE_STORE=database)', () => {
  let appFolder: string
  let app: RunningApp
  let output: ReturnType<typeof capture>
  const lines = () =>
    output.lines
      .join('')
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as JsonLine)

  beforeAll(async () => {
    appFolder = copyStarter()
    useStarterEnv({ LOG_FORMAT: 'json', LOG_CHANNEL: 'stdout', LOG_LEVEL: 'debug' })
    await migrate({ appFolder, log: () => {} })
    output = capture('stdout')
    app = await startApp(join(appFolder, 'bootstrap/app.ts'), { port: 0 })
  })

  afterAll(async () => {
    await app?.close()
    output?.restore()
    vi.unstubAllEnvs()
    if (appFolder !== undefined) rmSync(appFolder, { recursive: true, force: true })
  })

  test('Cache.remember caches (the second call does not run the callback); request id in lines and header', async () => {
    const first = await fetch(`${app.url}/api/stats`, { headers: { 'x-request-id': 'req-123' } })
    expect(first.headers.get('x-request-id')).toBe('req-123')
    expect(await first.json()).toEqual({ made: 1, at: '1970-01-01T00:00:00.000Z' })
    const second = await fetch(`${app.url}/api/stats`)
    expect(await second.json()).toEqual({ made: 1, at: '1970-01-01T00:00:00.000Z' })
    const generated = second.headers.get('x-request-id')
    expect(generated).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    // A request id that is not safe to log (spaces, quotes, too long) is replaced.
    const unsafe = await fetch(`${app.url}/api/stats`, { headers: { 'x-request-id': 'a b"c' } })
    expect(unsafe.headers.get('x-request-id')).not.toBe('a b"c')

    const read = lines().filter((line) => line.message === 'Stats read')
    expect(read[0]).toEqual({
      time: expect.any(String),
      level: 'info',
      message: 'Stats read',
      context: { tenant: 'acme', made: 1 },
      request: { id: 'req-123', method: 'GET', path: '/api/stats' },
    })
    expect(read[1]?.request?.id).toBe(generated)

    // Nest's Logger goes through Marg's logger: same format, same request id.
    const nest = lines().find((line) => line.message === 'Through Nest')
    expect(nest).toMatchObject({
      level: 'info',
      target: 'ShopController',
      context: { tenant: 'acme' },
      request: { id: 'req-123' },
    })
    // Nest's start-up lines are framework lines: debug.
    expect(lines().find((line) => line.target === 'RoutesResolver')?.level).toBe('debug')
    // SQL at debug, without the values.
    expect(
      lines().find((line) => line.target === 'DB' && /select .* from "cache"/.test(line.message)),
    ).toMatchObject({ level: 'debug', context: { ms: expect.any(Number) } })

    // The facade and constructor injection give the same cache.
    expect(app.nest.get(CacheManager).settings.default).toBe('database')
  })

  test("5xx are logged at error with the stack; 4xx are not; Nest's responses stay the same", async () => {
    const broken = await fetch(`${app.url}/api/broken`)
    expect(broken.status).toBe(500)
    expect(await broken.json()).toEqual({ statusCode: 500, message: 'Internal server error' })
    const unavailable = await fetch(`${app.url}/api/unavailable`)
    expect(unavailable.status).toBe(503)
    expect(await unavailable.json()).toEqual({
      statusCode: 503,
      message: 'Down for maintenance',
      error: 'Service Unavailable',
    })
    const missing = await fetch(`${app.url}/api/missing`)
    expect(missing.status).toBe(404)

    const errors = lines().filter((line) => line.level === 'error')
    expect(errors.map((line) => [line.message, line.request?.path])).toEqual([
      ['Kaboom', '/api/broken'],
      ['Down for maintenance', '/api/unavailable'],
    ])
    const exception = errors[0]?.context.exception as { class: string; stack: string }
    expect(exception.class).toBe('Error')
    expect(exception.stack).toContain('ShopController.broken')
    expect(errors[1]?.context.exception).toMatchObject({ class: 'ServiceUnavailableException' })
    expect(errors[0]?.request?.id).toBe(broken.headers.get('x-request-id'))
  })
})

test('LOG_CHANNEL=daily in an app: lines land in storage/logs; a bad LOG_LEVEL stops start-up', async () => {
  const appFolder = copyStarter()
  try {
    useStarterEnv({ LOG_CHANNEL: 'daily', LOG_LEVEL: 'info', CACHE_STORE: 'memory' })
    await migrate({ appFolder, log: () => {} })
    const app = await startApp(join(appFolder, 'bootstrap/app.ts'), { port: 0 })
    await fetch(`${app.url}/api/stats`)
    await app.close()
    const file = new DailyFile(appFolder, 14).fileFor(new Date())
    const text = readFileSync(file, 'utf8')
    expect(text).toMatch(
      /INFO: Stats read \{"tenant":"acme","made":1\} \{"request":"[\w-]+","method":"GET","path":"\/api\/stats"\}/,
    )
    expect(text).not.toContain('RoutesResolver') // debug lines are below LOG_LEVEL=info

    vi.stubEnv('LOG_LEVEL', 'loud')
    vi.stubEnv('LOG_CHANNEL', 'stderr,file')
    await expect(startApp(join(appFolder, 'bootstrap/app.ts'), { port: 0 })).rejects.toThrow(
      /LOG_LEVEL must be one of emergency, alert, critical, error, warning, notice, info, debug, got "loud"[\s\S]*LOG_CHANNEL must be stderr, stdout, daily or a comma list of them, got "file"/,
    )
  } finally {
    vi.unstubAllEnvs()
    rmSync(appFolder, { recursive: true, force: true })
  }
})

test('CACHE_STORE=redis: a Redis that is not there stops start-up with a clear message', async () => {
  const appFolder = copyStarter()
  try {
    useStarterEnv({ CACHE_STORE: 'redis', REDIS_URL: 'redis://127.0.0.1:1' })
    await migrate({ appFolder, log: () => {} })
    await expect(
      startApp(join(appFolder, 'bootstrap/app.ts'), { port: 0, logs: false }),
    ).rejects.toThrow('Marg cannot connect to Redis at 127.0.0.1:1')
  } finally {
    vi.unstubAllEnvs()
    rmSync(appFolder, { recursive: true, force: true })
  }
})

test.skipIf(!redisUrl)(
  'CACHE_STORE=redis in an app: Cache.remember and the rate limiter use Redis',
  async () => {
    const appFolder = copyStarter()
    const prefix = `marg_app_${process.pid}_${Math.random().toString(36).slice(2, 8)}_`
    try {
      useStarterEnv({ CACHE_STORE: 'redis', REDIS_URL: redisUrl as string, CACHE_PREFIX: prefix })
      await migrate({ appFolder, log: () => {} })
      const app = await startApp(join(appFolder, 'bootstrap/app.ts'), { port: 0, logs: false })
      try {
        expect(await (await fetch(`${app.url}/api/stats`)).json()).toMatchObject({ made: 1 })
        expect(await (await fetch(`${app.url}/api/stats`)).json()).toMatchObject({ made: 1 })
        const cache = app.nest.get(CacheManager)
        expect(await cache.store('redis').has('stats')).toBe(true)
        expect(await cache.store('database').has('stats')).toBe(false)
        for (let attempt = 1; attempt <= 5; attempt += 1) {
          await fetch(`${app.url}/api/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
            body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong-password' }),
          })
        }
        const blocked = await fetch(`${app.url}/api/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
          body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong-password' }),
        })
        expect(blocked.status).toBe(429)
        await cache.flush()
      } finally {
        await app.close()
      }
    } finally {
      vi.unstubAllEnvs()
      rmSync(appFolder, { recursive: true, force: true })
    }
  },
)
