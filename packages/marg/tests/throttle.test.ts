/**
 * Rate limits (fixtures/throttle-app): `Throttle.perMinute(60)` and friends, attached like
 * middleware. Counts live in the cache (the memory store here), and follow the app's clock.
 * throttle-types.test.ts checks the types.
 */
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { MemoryStore, RateLimiterManager, Repository } from '../src/cache/index.js'
import { type Clock, clockToken } from '../src/core/clock.js'
import type { RunningApp } from '../src/core/index.js'
import { listRoutes } from '../src/core/route-list.js'
import { startAppWith } from '../src/core/start-app.js'
import { Route, Throttle } from '../src/http/index.js'
import { type Request, response } from '../src/http/middleware.js'
import { collectRoutes } from '../src/http/route.js'
import { ThrottleRequests, throttleCounters } from '../src/http/throttle.js'

const appFolder = join(import.meta.dirname, 'fixtures/throttle-app')
const quiet = { skipEnvFile: false, quietLogs: true, database: async () => ({}) as never }

async function start() {
  return startAppWith(join(appFolder, 'bootstrap/app.ts'), { port: 0 }, quiet)
}

let app: RunningApp
let clock: Clock

beforeAll(async () => {
  const started = await start()
  app = started.app
  clock = started.facades.boundValue(clockToken) as Clock
})

afterAll(async () => {
  await app.close()
})

/** A request like a tool (Insomnia, curl) sends it. `user`: logged in as that user id. */
async function call(
  path: string,
  { user, headers = {} }: { user?: number; headers?: Record<string, string> } = {},
  to = app,
) {
  const response = await fetch(`${to.url}${path}`, {
    headers: { ...headers, ...(user === undefined ? {} : { 'X-User': String(user) }) },
  })
  return {
    status: response.status,
    body: await response.json(),
    limit: response.headers.get('x-ratelimit-limit'),
    remaining: response.headers.get('x-ratelimit-remaining'),
    retryAfter: response.headers.get('retry-after'),
    reset: response.headers.get('x-ratelimit-reset'),
  }
}

async function statuses(paths: string[], options: Parameters<typeof call>[1] = {}, to = app) {
  const answers: number[] = []
  for (const path of paths) answers.push((await call(path, options, to)).status)
  return answers
}

describe('the limit', () => {
  test('under it: the headers; over it: 429, the JSON, Retry-After', async () => {
    const first = await call('/api/a', { user: 1 })
    expect(first).toMatchObject({
      status: 200,
      limit: '2',
      remaining: '1',
      retryAfter: null,
      reset: null,
    })
    expect(await call('/api/a', { user: 1 })).toMatchObject({ status: 200, remaining: '0' })

    const over = await call('/api/a', { user: 1 })
    expect(over.status).toBe(429)
    expect(over.body).toEqual({ message: 'Too Many Attempts.' })
    expect(over).toMatchObject({ limit: '2', remaining: '0' })
    expect(Number(over.retryAfter)).toBeGreaterThan(0)
    expect(Number(over.retryAfter)).toBeLessThanOrEqual(60)
    // When the window ends, as a Unix timestamp (like Laravel).
    const nowSeconds = Math.floor(clock.time() / 1000)
    expect(Number(over.reset) - nowSeconds - Number(over.retryAfter)).toBeGreaterThanOrEqual(-1)
    expect(Number(over.reset) - nowSeconds - Number(over.retryAfter)).toBeLessThanOrEqual(1)
  })

  test('stacked limits: the headers show the one with the fewest requests left', async () => {
    const paths = ['/api/stacked/one', '/api/stacked/one', '/api/stacked/one']
    expect(await statuses(paths, { user: 20 })).toEqual([200, 200, 200])
    // The group's limit has 0 left after this one; the route's own has 9.
    expect(await call('/api/stacked/two', { user: 20 })).toMatchObject({
      status: 200,
      limit: '4',
      remaining: '0',
    })
    expect(await call('/api/stacked/two', { user: 20 })).toMatchObject({
      status: 429,
      limit: '4',
      remaining: '0',
    })
  })

  test('error answers carry the headers too', async () => {
    const missing = await call('/api/missing', { user: 12 })
    expect(missing).toMatchObject({ status: 404, limit: '2', remaining: '1' })
  })

  test('time travel moves the window: after a minute, it starts again', async () => {
    expect(await statuses(['/api/b', '/api/b', '/api/b'], { user: 13 })).toEqual([200, 200, 429])
    clock.travel(61_000)
    expect(await call('/api/b', { user: 13 })).toMatchObject({ status: 200, remaining: '1' })
  })
})

describe('counters', () => {
  test('separate routes with separate values: separate counters', async () => {
    expect(await statuses(['/api/a', '/api/a', '/api/b', '/api/b'], { user: 2 })).toEqual([
      200, 200, 200, 200,
    ])
    expect(await statuses(['/api/a', '/api/b'], { user: 2 })).toEqual([429, 429])
  })

  test('one value in a group and on another route: one counter', async () => {
    const paths = ['/api/group/one', '/api/group/two', '/api/also-shared', '/api/group/two']
    expect(await statuses(paths, { user: 3 })).toEqual([200, 200, 200, 429])
  })

  test('a createApp() list: one counter for every route of the file', async () => {
    const paths = ['/page', '/other-page', '/page', '/other-page']
    expect(await statuses(paths, { user: 4 })).toEqual([200, 200, 200, 429])
    // The api list is another value: 1000 a minute.
    expect((await call('/api/group/one', { user: 4 })).limit).toBe('3')
  })

  test('.and(): every window must pass; the headers show the tightest', async () => {
    expect(
      await statuses(['/api/both', '/api/both', '/api/both', '/api/both'], { user: 5 }),
    ).toEqual([200, 200, 200, 429])
    // The minute is over; the 10 minutes are not (3 of 4 used: the 429 did not count).
    clock.travel(61_000)
    expect(await call('/api/both', { user: 5 })).toMatchObject({
      status: 200,
      limit: '4',
      remaining: '0',
    })
    const over = await call('/api/both', { user: 5 })
    expect(over).toMatchObject({ status: 429, limit: '4', remaining: '0' })
    expect(Number(over.retryAfter)).toBeGreaterThan(500)
  })

  test('.by(): the key from the request, not the user', async () => {
    const team = (name: string, user: number) => ({ user, headers: { 'X-Team': name } })
    expect(await statuses(['/api/by', '/api/by'], team('red', 6))).toEqual([200, 200])
    expect(await statuses(['/api/by'], team('red', 7))).toEqual([429])
    expect(await statuses(['/api/by'], team('blue', 7))).toEqual([200])
  })

  test('.bucket(): routes with the same name share the counter', async () => {
    const paths = ['/api/bucket-a', '/api/bucket-b', '/api/bucket-a']
    expect(await statuses(paths, { user: 8 })).toEqual([200, 200, 429])
  })

  test('.global(): one counter for everyone', async () => {
    expect(await statuses(['/api/global'], { user: 9 })).toEqual([200])
    expect(await statuses(['/api/global'], { user: 10 })).toEqual([200])
    expect(await statuses(['/api/global'])).toEqual([429])
  })
})

describe('who counts', () => {
  test('the logged-in user, else the client’s IP', async () => {
    expect(await statuses(['/api/a', '/api/a', '/api/a'])).toEqual([200, 200, 429])
    // A user has their own count, from the same IP.
    expect(await statuses(['/api/a'], { user: 11 })).toEqual([200])
  })

  test('X-Forwarded-For counts only with TRUSTED_PROXIES', async () => {
    const from = (ip: string) => ({ headers: { 'X-Forwarded-For': ip } })
    // Not trusted (the default): the header is ignored, so both are the same client.
    expect(await statuses(['/api/missing'], from('1.1.1.1'))).toEqual([404])
    expect(await statuses(['/api/missing'], from('2.2.2.2'))).toEqual([404])
    expect(await statuses(['/api/missing'], from('3.3.3.3'))).toEqual([429])

    vi.stubEnv('TRUSTED_PROXIES', 'loopback')
    const behindProxy = (await start()).app
    try {
      expect(
        await statuses(['/api/missing', '/api/missing'], from('1.1.1.1'), behindProxy),
      ).toEqual([404, 404])
      expect(await statuses(['/api/missing'], from('1.1.1.1'), behindProxy)).toEqual([429])
      expect(await statuses(['/api/missing'], from('2.2.2.2'), behindProxy)).toEqual([404])
    } finally {
      await behindProxy.close()
      vi.unstubAllEnvs()
    }
  })
})

describe('under load (a store that takes 0–5 ms per call, like a database or Redis)', () => {
  /** A memory store whose every call waits a little, so parallel requests interleave. */
  class SlowStore extends MemoryStore {
    readonly countKeys = new Set<string>()
    private wait() {
      return new Promise((done) => setTimeout(done, Math.random() * 5))
    }
    override async get(key: string) {
      await this.wait()
      return super.get(key)
    }
    override async add(key: string, value: string, seconds: number | undefined) {
      await this.wait()
      return super.add(key, value, seconds)
    }
    override async put(key: string, value: string, seconds: number | undefined) {
      await this.wait()
      return super.put(key, value, seconds)
    }
    override async increment(key: string, by: number) {
      if (!key.endsWith(':timer')) this.countKeys.add(key)
      await this.wait()
      return super.increment(key, by)
    }
    override async forget(key: string) {
      await this.wait()
      return super.forget(key)
    }
  }

  /** Sends 50 requests at once through one limit; gives how many passed and the final counts. */
  async function fifty(limit: Throttle) {
    const store = new SlowStore()
    const runner = new ThrottleRequests(
      limit,
      'test',
      new RateLimiterManager(new Repository(store)),
    )
    const request = { ip: '9.9.9.9', headers: {} } as unknown as Request
    const answers = await Promise.all(
      Array.from({ length: 50 }, () =>
        runner
          .handle(request, async () => response({ ok: true }))
          .then(
            () => 200,
            (error: { getStatus(): number }) => error.getStatus(),
          ),
      ),
    )
    const counts = await Promise.all(
      [...store.countKeys].map(async (key) =>
        Number(await MemoryStore.prototype.get.call(store, key)),
      ),
    )
    return { passed: answers.filter((status) => status === 200).length, counts }
  }

  test('one window: exactly the limit passes, and the count is exact', async () => {
    expect(await fifty(Throttle.perMinute(5))).toEqual({ passed: 5, counts: [5] })
  })

  test('.and(): a request turned away does not count in any window', async () => {
    expect(await fifty(Throttle.perMinute(5).and(Throttle.perHour(1000)))).toEqual({
      passed: 5,
      counts: [5, 5],
    })
  })
})

describe('counter names', () => {
  test('from the first place a value is attached and its limits: the same on every start', () => {
    const names = () => {
      const api = Throttle.perMinute(60)
      const route = Throttle.perMinute(10)
      const sameLimits = Throttle.perMinute(10)
      const named = Throttle.perMinute(5).bucket('uploads')
      const combined = Throttle.perMinute(10)
        .and(Throttle.perDay(100))
        .by(() => 'x')
      const counters = throttleCounters([
        { place: 'api', entries: [api] },
        { place: 'POST /api/messages', entries: [api, route, sameLimits, combined] },
        { place: 'POST /api/uploads', entries: [named, route] },
      ])
      return [api, route, sameLimits, named, combined].map((value) => counters.get(value))
    }

    expect(names()).toEqual([
      'api 60/60s user-or-ip',
      'POST /api/messages 10/60s user-or-ip',
      'POST /api/messages 10/60s user-or-ip #2',
      'bucket uploads',
      'POST /api/messages 10/60s+100/86400s by',
    ])
    expect(names()).toEqual(names())
  })
})

describe('marg route:list', () => {
  test('shows each limit readably, in the order it runs', async () => {
    const routes = await listRoutes({ directory: appFolder, extension: '.ts' })
    const middleware = Object.fromEntries(
      routes.map((route) => [`${route.method} ${route.path}`, route.middleware.join(', ')]),
    )

    expect(middleware).toMatchObject({
      'GET /api/a': 'Throttle:1000/minute, Throttle:2/minute',
      'GET /api/group/one': 'Throttle:1000/minute, Throttle:3/minute',
      'GET /api/both': 'Throttle:1000/minute, Throttle:3/minute+4/10 minutes',
      'GET /api/by': 'Throttle:1000/minute, Throttle:2/minute (by)',
      'GET /api/bucket-a': 'Throttle:1000/minute, Throttle:2/minute (bucket uploads)',
      'GET /api/global': 'Throttle:1000/minute, Throttle:2/minute (global)',
      'GET /page': 'Throttle:3/minute',
    })
  })
})

describe('mistakes', () => {
  test('a limit that is not a whole number, or a window that is too short, says so', () => {
    expect(() => Throttle.perMinute(0)).toThrow(
      'Throttle.perMinute(0): the limit must be a whole number of 1 or more.',
    )
    expect(() => Throttle.per(5, '0.5 seconds')).toThrow(
      `Throttle.per(5, "0.5 seconds"): the window must be a whole number of seconds, 1 or more`,
    )
    expect(() => Throttle.perMinute(5).and(Throttle.perMinute(10))).toThrow(
      'Throttle: two limits for the same window (minute). Keep one of them.',
    )
    expect(() => Throttle.perMinute(5).and(Throttle.perDay(10).global())).toThrow(
      'Throttle: set .by(), .bucket() and .global() on the whole limit, after .and()',
    )
  })

  test("Laravel's 'throttle:60,1' string says what to write instead", async () => {
    class PageController {
      index() {
        return {}
      }
    }
    const loading = collectRoutes(async () => {
      Route.get('/x', [PageController, 'index']).middleware('throttle:60,1' as never)
    })
    await expect(loading).rejects.toThrow(
      "A route file: 'throttle:60,1' is not a built-in middleware. A rate limit is a value: `Throttle.perMinute(60)`, from marg/http.",
    )
  })
})
