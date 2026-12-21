/**
 * Errors (fixtures/errors-app): one JSON shape for every error (`{ message }`, plus `errors` on
 * 422), `createApp({ errors: { report, render, dontReport } })`, errors that handle themselves,
 * APP_DEBUG, JSON or HTML on web routes, and the app's own Nest filters winning.
 * testing-errors.test.ts has `app.fakeErrors()`; errors-build.test.ts the production path.
 */
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { checkAppParameters } from '../src/core/check-app.js'
import type { RunningApp } from '../src/core/index.js'
import { startAppWith } from '../src/core/start-app.js'
import { type LoggedLine, LogManager } from '../src/log/logger.js'
import { contexts, reports } from './fixtures/errors-app/src/errors/errors.js'
import { tracked } from './fixtures/errors-app/src/errors/FiltersModule.js'

const appFolder = join(import.meta.dirname, 'fixtures/errors-app')
const quiet = { skipEnvFile: false, quietLogs: true, database: async () => ({}) as never }

async function start(env: Record<string, string>) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
  try {
    const { app } = await startAppWith(join(appFolder, 'bootstrap/app.ts'), { port: 0 }, quiet)
    const lines: LoggedLine[] = []
    app.nest.get(LogManager).listen((line) => lines.push(line))
    return { app, lines }
  } finally {
    vi.unstubAllEnvs()
  }
}

/** A request like a tool (Insomnia, curl) sends it: no Origin, Referer or Sec-Fetch-Site. */
async function call(app: RunningApp, path: string, init: RequestInit = {}) {
  const response = await fetch(`${app.url}${path}`, init)
  const text = await response.text()
  const type = response.headers.get('content-type') ?? ''
  return {
    status: response.status,
    type,
    body: type.includes('json') ? JSON.parse(text) : text,
    headers: response.headers,
  }
}

const browser = {
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0',
}

describe('with APP_DEBUG=false', () => {
  let app: RunningApp
  let lines: LoggedLine[]
  const errorLines = () =>
    lines.filter((line) => line.level === 'error').map((line) => line.message)

  beforeAll(async () => {
    ;({ app, lines } = await start({ APP_DEBUG: 'false', APP_ENV: 'testing' }))
  })

  afterAll(async () => {
    await app.close()
  })

  beforeEach(() => {
    reports.length = 0
    contexts.length = 0
    tracked.length = 0
    lines.length = 0
  })

  const get = (path: string, init?: RequestInit) => call(app, path, init)

  describe('one JSON shape, from every source', () => {
    test('a thrown error: 500 "Server Error", nothing else', async () => {
      expect(await get('/api/plain')).toMatchObject({
        status: 500,
        body: { message: 'Server Error' },
      })
      expect((await get('/api/plain')).body).toEqual({ message: 'Server Error' })
      expect((await get('/api/thrown-string')).body).toEqual({ message: 'Server Error' })
    })

    test('Nest’s HttpException: its message, without "error" and "statusCode"', async () => {
      expect(await get('/api/bad-request')).toMatchObject({
        status: 400,
        body: { message: 'Bad title' },
      })
      expect((await get('/api/bad-request')).body).toEqual({ message: 'Bad title' })
      // 5xx HttpExceptions keep their message (like Laravel's HttpException).
      expect(await get('/api/unavailable')).toMatchObject({ status: 503 })
      expect((await get('/api/unavailable')).body).toEqual({ message: 'Down for maintenance' })
    })

    test('a Nest exception with other keys keeps them', async () => {
      const pipe = await get('/api/validation-pipe')
      expect(pipe.status).toBe(400)
      expect(pipe.body).toEqual({
        message: 'title must be a string (and 1 more error)',
        messages: ['title must be a string', 'body should not be empty'],
      })
      const custom = await get('/api/custom-body')
      expect(custom.status).toBe(409)
      expect(custom.body).toEqual({ message: 'The email is taken.', code: 'email_taken' })
    })

    test('Nest pipes: ParseIntPipe', async () => {
      expect(await get('/api/numbers/abc')).toEqual(
        expect.objectContaining({
          status: 400,
          body: { message: 'Validation failed (numeric string is expected)' },
        }),
      )
      expect((await get('/api/numbers/7')).body).toEqual({ id: 7 })
    })

    test('abort(): Laravel’s messages, or the status text', async () => {
      expect(await get('/api/abort-404')).toMatchObject({ status: 404 })
      expect((await get('/api/abort-404')).body).toEqual({ message: 'Not Found' })
      expect((await get('/api/abort-402')).body).toEqual({ message: 'Please subscribe.' })
    })

    test('policies: deny() and denyAsNotFound()', async () => {
      expect(await get('/api/denied')).toMatchObject({ status: 403 })
      expect((await get('/api/denied')).body).toEqual({ message: 'You do not own this thing.' })
      expect(await get('/api/denied-as-not-found')).toMatchObject({ status: 404 })
      expect((await get('/api/denied-as-not-found')).body).toEqual({ message: 'Not Found' })
    })

    test('request classes: 403 from authorize(), 422 with errors', async () => {
      const post = (headers: Record<string, string>, body: unknown) =>
        get('/api/things', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify(body),
        })
      const refused = await post({}, { title: 'Hi' })
      expect(refused.status).toBe(403)
      expect(refused.body).toEqual({ message: 'This action is unauthorized.' })
      const invalid = await post({ 'X-May': 'yes' }, {})
      expect(invalid.status).toBe(422)
      expect(invalid.body).toEqual({
        message: 'The title field is required.',
        errors: { title: ['The title field is required.'] },
      })
    })

    test('the auth and guest middleware: 401 and 403', async () => {
      expect(await get('/api/members')).toMatchObject({
        status: 401,
        body: { message: 'Unauthenticated.' },
      })
      const guestOnly = await get('/api/guests', { headers: { 'X-User': 'Ada' } })
      expect(guestOnly.status).toBe(403)
      expect(guestOnly.body).toEqual({ message: 'Already authenticated.' })
    })

    test('Throttle: 429 with Retry-After and the X-RateLimit headers', async () => {
      await get('/api/limited')
      const limited = await get('/api/limited')
      expect(limited.status).toBe(429)
      expect(limited.body).toEqual({ message: 'Too Many Attempts.' })
      expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
      expect(limited.headers.get('x-ratelimit-limit')).toBe('1')
      expect(limited.headers.get('x-ratelimit-remaining')).toBe('0')
    })

    test('CSRF on a web route: 403 "CSRF token mismatch."', async () => {
      const refused = await get('/web/things', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: '{"title":"Hi"}',
      })
      expect(refused.status).toBe(403)
      expect(Object.keys(refused.body)).toEqual(['message'])
      expect(refused.body.message).toMatch(/^CSRF token mismatch\./)
    })

    test('an unknown route: 404 "Not Found"', async () => {
      expect(await get('/api/nothing-here')).toMatchObject({ status: 404 })
      expect((await get('/api/nothing-here')).body).toEqual({ message: 'Not Found' })
      // From a tool, outside /api too.
      expect((await get('/nothing-here', { method: 'POST' })).body).toEqual({
        message: 'Not Found',
      })
    })

    test('before routing: a bad JSON body is 400, a body too large is 413', async () => {
      const bad = await get('/api/things', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"title":',
      })
      expect(bad.status).toBe(400)
      expect(bad.body).toEqual({ message: 'The request body is not valid JSON.' })
      const large = await get('/api/things', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'x'.repeat(200_000) }),
      })
      expect(large.status).toBe(413)
      expect(large.body).toEqual({ message: 'The request body is too large.' })
    })

    test('/API in capitals reaches /api routes, so it answers JSON too', async () => {
      const response = await get('/API/plain', { headers: browser })
      expect(response.status).toBe(500)
      expect(response.type).toContain('application/json')
    })

    test('any thrown value: reported and answered, never breaking either', async () => {
      const kinds = ['null-prototype', 'symbol', 'undefined', 'getters', 'message-getter']
      for (const kind of kinds) {
        const response = await get(`/api/weird/${kind}`)
        expect([kind, response.status, response.body]).toEqual([
          kind,
          500,
          { message: 'Server Error' },
        ])
      }
      // One line each. (The app's [Error, …] hook reads `message`, which throws for the last one:
      // that failure is logged too, and the report goes on.)
      expect(errorLines().filter((line) => !line.startsWith('Reporting an error failed'))).toEqual([
        '(a thrown object that cannot be shown)',
        'Symbol(odd)',
        'undefined',
        '(a thrown object that cannot be shown)',
        '(a thrown Error that cannot be shown)',
      ])
    })
  })

  describe('report, render and dontReport (bootstrap/app.ts)', () => {
    test('a plain error: the Error hook runs, and the default log line', async () => {
      await get('/api/plain')
      expect(reports).toEqual(['any: Kaboom at /srv/secret'])
      expect(errorLines()).toEqual(['Kaboom at /srv/secret'])
      const line = lines.find((one) => one.level === 'error')
      expect(line?.context.exception).toBeInstanceOf(Error)
      expect(line?.requestId).toEqual(expect.any(String))
    })

    test('render: the hook’s answer; report: every hook that matches, in order', async () => {
      const quota = await get('/api/quota')
      expect(quota.status).toBe(409)
      expect(quota.body).toEqual({
        message: 'The quota of 25 is used up.',
        limit: 25,
        path: '/api/quota',
      })
      expect(reports).toEqual(['quota: 25', 'any: The quota of 25 is used up.'])
      expect(errorLines()).toEqual(['The quota of 25 is used up.'])
    })

    test('subclasses match; dontReport skips the hooks and the log', async () => {
      const daily = await get('/api/daily-quota')
      expect(daily.status).toBe(409)
      expect(daily.body).toMatchObject({ message: 'The daily quota is used up.', limit: 10 })
      expect(reports).toEqual([])
      expect(errorLines()).toEqual([])
    })

    test('a render hook that gives undefined: the default answer', async () => {
      const ignored = await get('/api/ignored')
      expect(ignored.status).toBe(500)
      expect(ignored.body).toEqual({ message: 'Server Error' })
    })

    test('HTTP errors below 500 are not reported; 5xx are', async () => {
      for (const path of ['/api/bad-request', '/api/abort-404', '/api/denied', '/api/members']) {
        await get(path)
      }
      await get('/api/nothing-here')
      expect(reports).toEqual([])
      expect(errorLines()).toEqual([])
      await get('/api/unavailable')
      expect(reports).toEqual(['any: Down for maintenance'])
      expect(errorLines()).toEqual(['Down for maintenance'])
    })
  })

  describe('errors that handle themselves', () => {
    test('HttpError 409: that status and its message; not reported', async () => {
      const stock = await get('/api/out-of-stock')
      expect(stock.status).toBe(409)
      expect(stock.body).toEqual({ message: 'Only 2 left in stock.' })
      const inline = await get('/api/http-error-inline')
      expect(inline.status).toBe(410)
      expect(inline.body).toEqual({ message: 'Gone for good.' })
      expect(reports).toEqual([])
    })

    test('HttpError 503: its message and Retry-After; reported', async () => {
      const unavailable = await get('/api/service-unavailable')
      expect(unavailable.status).toBe(503)
      expect(unavailable.body).toEqual({ message: 'Back in two minutes.' })
      expect(unavailable.headers.get('retry-after')).toBe('120')
      expect(reports).toEqual(['any: Back in two minutes.'])
    })

    test('a subclass of a subclass keeps the status, and is named after its class', async () => {
      const line = await get('/api/invalid-order-line')
      expect(line.status).toBe(422)
      expect(line.body).toEqual({ message: 'Line 2 has no product.' })
    })

    test('a wrong status is a clear error naming the class, not a silent 500', async () => {
      const wrong = await get('/api/wrong-status')
      expect(wrong.status).toBe(500)
      expect(wrong.body).toEqual({ message: 'Server Error' })
      expect(errorLines()).toEqual([
        'WrongStatus.status is 700: an HttpError’s status must be a number from 400 to 599.',
      ])
    })

    test('a `status` field on other errors (axios, OpenAI SDK) is ignored: a hidden 500, reported', async () => {
      for (const path of ['/api/axios-like', '/api/openai-like', '/api/upstream']) {
        const response = await get(path)
        expect([path, response.status, response.body]).toEqual([
          path,
          500,
          { message: 'Server Error' },
        ])
      }
      expect(errorLines()).toEqual([
        'Request failed with status code 404 (https://api.internal/keys/sk-secret)',
        '401 Incorrect API key provided: sk-proj-secret',
        'The upstream at 10.0.0.7 is down.',
      ])
      expect(reports).toHaveLength(3)
    })

    test('a render(request) method gives the whole answer', async () => {
      const own = await get('/api/renders-itself')
      expect(own.status).toBe(418)
      expect(own.body).toEqual({ message: 'Rendered by the error.', path: '/api/renders-itself' })
      const nothing = await get('/api/renders-nothing')
      expect(nothing.status).toBe(500)
      expect(nothing.body).toEqual({ message: 'Server Error' })
    })

    test('a report() method replaces the hooks and the default log line', async () => {
      await get('/api/reports-itself')
      expect(reports).toEqual(['self: I report myself'])
      expect(errorLines()).toEqual([])
    })

    test('report() returning false: the hooks and the log line run too', async () => {
      await get('/api/reports-and-goes-on')
      expect(reports).toEqual(['self first: I report first', 'any: I report first'])
      expect(errorLines()).toEqual(['I report first'])
    })

    test('report() and the hooks get the request id, method and path', async () => {
      await get('/api/quota', { headers: { 'X-Request-Id': 'req-quota-1' } })
      await get('/api/reports-itself', { headers: { 'X-Request-Id': 'req-self-1' } })
      expect(contexts).toEqual([
        { requestId: 'req-quota-1', method: 'GET', path: '/api/quota' },
        { requestId: 'req-self-1', method: 'GET', path: '/api/reports-itself' },
      ])
    })
  })

  describe('the app’s own Nest filters win', () => {
    test('a global filter (APP_FILTER in an imported module)', async () => {
      const response = await get('/api/app-filter')
      expect(response.status).toBe(200)
      expect(response.body).toEqual({ caughtBy: 'global app filter', message: 'Mine' })
      // The app's filter answers; Marg still reports (rendering never stops reporting).
      expect(reports).toEqual(['any: Mine'])
      expect(errorLines()).toEqual(['Mine'])
    })

    test('@UseFilters() on a method and on a class', async () => {
      expect(await get('/api/method-filter')).toMatchObject({
        status: 418,
        body: { caughtBy: 'teapot filter', message: 'Caught by the method filter' },
      })
      expect(await get('/api/class-filter')).toMatchObject({
        status: 418,
        body: { caughtBy: 'teapot filter', message: 'Caught by the class filter' },
      })
      expect(reports).toEqual(['any: Caught by the method filter'])
    })
  })

  describe('reporting does not depend on the filter that answers', () => {
    test('Nest’s @Catch(HttpException) on a 503 and a 500: answered by it, reported once', async () => {
      expect(await get('/api/caught/unavailable')).toMatchObject({
        status: 503,
        body: { caughtBy: 'http filter', message: 'Down for maintenance' },
      })
      expect(await get('/api/caught/internal')).toMatchObject({
        status: 500,
        body: { caughtBy: 'http filter', message: 'Broken inside' },
      })
      // A 404 is still not reported.
      expect((await get('/api/caught/not-found')).body).toMatchObject({ caughtBy: 'http filter' })
      expect(reports).toEqual(['any: Down for maintenance', 'any: Broken inside'])
      expect(errorLines()).toEqual(['Down for maintenance', 'Broken inside'])
    })

    test('a @Catch() catch-all on the controller, also for a guard’s error', async () => {
      expect(await get('/api/caught/plain')).toMatchObject({
        status: 500,
        body: { caughtBy: 'catch-all', message: 'Caught by the catch-all' },
      })
      expect(await get('/api/caught/guarded')).toMatchObject({
        status: 500,
        body: { caughtBy: 'catch-all', message: 'The guard broke' },
      })
      expect(reports).toEqual(['any: Caught by the catch-all', 'any: The guard broke'])
      expect(errorLines()).toEqual(['Caught by the catch-all', 'The guard broke'])
    })
  })

  describe('MargExceptionFilter: a filter of your own, then Marg’s answer', () => {
    test('super.catch() gives Marg’s JSON on /api and the page to a browser', async () => {
      expect(await get('/api/tracker')).toMatchObject({
        status: 500,
        body: { message: 'Server Error' },
      })
      const page = await get('/web/tracker', { headers: browser })
      expect(page.status).toBe(500)
      expect(page.type).toContain('text/html')
      expect(tracked).toEqual(['Sent to the tracker', 'Sent to the tracker'])
      // Reported once per request, by Marg, before the filter.
      expect(reports).toEqual(['any: Sent to the tracker', 'any: Sent to the tracker'])
    })
  })

  describe('JSON or HTML', () => {
    test('/api routes always answer JSON, even to a browser', async () => {
      const response = await get('/api/plain', { headers: browser })
      expect(response.type).toContain('application/json')
      expect(response.body).toEqual({ message: 'Server Error' })
    })

    test('a web route answers a browser with an HTML page', async () => {
      const page = await get('/web/plain', { headers: browser })
      expect(page.status).toBe(500)
      expect(page.type).toContain('text/html')
      expect(page.body).toContain('<title>500 Server Error</title>')
      expect(page.body).not.toContain('Kaboom')
      expect(page.body).not.toContain('/web/plain')

      const notFound = await get('/nothing-here', { headers: browser })
      expect(notFound.status).toBe(404)
      expect(notFound.type).toContain('text/html')
      expect(notFound.body).toContain('Not Found')
    })

    test('a web route answers JSON when asked: Accept with json, or */* from a tool', async () => {
      const json = await get('/web/plain', { headers: { Accept: 'application/json' } })
      expect(json.type).toContain('application/json')
      expect(json.body).toEqual({ message: 'Server Error' })
      const tool = await get('/web/plain', {
        headers: { Accept: '*/*', 'User-Agent': 'insomnia/12.0' },
      })
      expect(tool.body).toEqual({ message: 'Server Error' })
      const noAccept = await get('/web/plain', { headers: { 'User-Agent': 'curl/8.9' } })
      expect(noAccept.body).toEqual({ message: 'Server Error' })
      // A browser asking for anything gets the page.
      const anything = await get('/web/plain', { headers: { ...browser, Accept: '*/*' } })
      expect(anything.type).toContain('text/html')
    })

    test('a render hook answers the same on a web route', async () => {
      const quota = await get('/web/quota', { headers: browser })
      expect(quota.status).toBe(409)
      expect(quota.body).toMatchObject({ limit: 25 })
    })

    test('Nest’s own controllers outside /api are web routes', async () => {
      expect((await get('/nest/broken', { headers: browser })).type).toContain('text/html')
      expect((await get('/nest/broken')).body).toEqual({ message: 'Server Error' })
    })

    test('the page escapes everything: a message can hold user input', async () => {
      const text = encodeURIComponent('<script>alert("x")</script> & \'more\'')
      const page = await get(`/web/echo?text=${text}`, { headers: browser })
      expect(page.status).toBe(400)
      expect(page.body).not.toContain('<script>alert')
      expect(page.body).toContain(
        'Not allowed: &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;more&#39;',
      )
    })

    test('a 422 page lists the field errors', async () => {
      const page = await get('/web/things', {
        method: 'POST',
        headers: { ...browser, 'Sec-Fetch-Site': 'same-origin', 'X-May': 'yes' },
      })
      expect(page.status).toBe(422)
      expect(page.type).toContain('text/html')
      expect(page.body).toContain('The title field is required.')
    })
  })
})

describe('with APP_DEBUG=true', () => {
  let app: RunningApp

  beforeAll(async () => {
    ;({ app } = await start({ APP_DEBUG: 'true', APP_ENV: 'local' }))
  })

  afterAll(async () => {
    await app.close()
  })

  test('5xx answers add exception, file, line and trace', async () => {
    const response = await call(app, '/api/plain')
    expect(response.status).toBe(500)
    expect(response.body).toEqual({
      message: 'Kaboom at /srv/secret',
      exception: 'Error',
      file: expect.stringContaining('ErrorController.ts'),
      line: expect.any(Number),
      trace: expect.any(Array),
    })
    expect(response.body.trace[0]).toContain('ErrorController.plain')

    // Not a Nest or Marg file: the app's own line. Package frames are marked.
    const aborted = await call(app, '/api/abort-503')
    expect(aborted.body.file).toContain('ErrorController.ts')
    expect(aborted.body.trace.some((frame: string) => frame.startsWith('vendor: '))).toBe(true)
    expect(aborted.body.trace.join('\n')).not.toContain('node_modules/.pnpm')

    const upstream = await call(app, '/api/upstream')
    expect(upstream.body).toMatchObject({
      message: 'The upstream at 10.0.0.7 is down.',
      exception: 'UpstreamDown',
    })
  })

  test('below 500, nothing is added', async () => {
    expect((await call(app, '/api/bad-request')).body).toEqual({ message: 'Bad title' })
  })

  test('the HTML page shows the trace, and the request’s method and path', async () => {
    const page = await call(app, '/web/plain', { headers: browser })
    expect(page.type).toContain('text/html')
    expect(page.body).toContain('Kaboom at /srv/secret')
    expect(page.body).toContain('GET /web/plain')
    expect(page.body).toContain('ErrorController.plain')
  })
})

describe('APP_DEBUG=true on a server (APP_ENV not local or testing)', () => {
  /** What start-up writes to stderr with these settings. */
  async function startupOutput(env: Record<string, string>) {
    const lines: string[] = []
    const write = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        lines.push(String(chunk))
        return true
      })
    let app: RunningApp | undefined
    try {
      for (const [name, value] of Object.entries({ ...env, LOG_CHANNEL: 'stderr' })) {
        vi.stubEnv(name, value)
      }
      ;({ app } = await startAppWith(join(appFolder, 'bootstrap/app.ts'), { port: 0 }, undefined))
    } finally {
      vi.unstubAllEnvs()
      write.mockRestore()
      await app?.close()
    }
    return lines.join('')
  }

  test('start-up warns loudly in production and in staging (any server)', async () => {
    for (const env of ['production', 'staging']) {
      const output = await startupOutput({ APP_DEBUG: 'true', APP_ENV: env })
      const warning = output.split('\n').find((line) => line.includes('APP_DEBUG=true'))
      expect(warning).toContain('WARNING')
      expect(warning).toContain(`APP_DEBUG=true with APP_ENV=${env}`)
      expect(warning).toContain('Set APP_DEBUG=false on every server')
    }
  })

  test('not with APP_ENV=local or testing, nor with APP_DEBUG=false', async () => {
    for (const env of [
      { APP_DEBUG: 'true', APP_ENV: 'local' },
      { APP_DEBUG: 'true', APP_ENV: 'testing' },
      { APP_DEBUG: 'false', APP_ENV: 'staging' },
    ]) {
      expect(await startupOutput(env), JSON.stringify(env)).not.toContain('APP_DEBUG=true')
    }
  })

  test('marg build’s checks warn too (staging)', async () => {
    vi.stubEnv('APP_DEBUG', 'true')
    vi.stubEnv('APP_ENV', 'staging')
    try {
      const warnings = await checkAppParameters({ directory: appFolder, extension: '.ts' })
      expect(warnings[0]).toContain('APP_DEBUG=true with APP_ENV=staging')
    } finally {
      vi.unstubAllEnvs()
    }
    vi.stubEnv('APP_DEBUG', 'true')
    vi.stubEnv('APP_ENV', 'local')
    try {
      const warnings = await checkAppParameters({ directory: appFolder, extension: '.ts' })
      expect(warnings.join('\n')).not.toContain('APP_DEBUG=true')
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
