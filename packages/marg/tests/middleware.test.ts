/**
 * Middleware (fixtures/middleware-app): classes with handle(request, next), attached by class in
 * route files, groups and createApp({ middleware }), run in the order written, before
 * validation, next to Nest's own guards. middleware-types.test.ts checks the types.
 */
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import type { RunningApp } from '../src/core/index.js'
import { listRoutes } from '../src/core/route-list.js'
import { startAppWith } from '../src/core/start-app.js'
import { abort, Route } from '../src/http/index.js'
import { collectRoutes } from '../src/http/route.js'
import { LogManager } from '../src/log/logger.js'
import { ran } from './fixtures/middleware-app/src/http/controllers/ReportController.js'
import { Trace } from './fixtures/middleware-app/src/http/middleware/Trace.js'
import { Visits } from './fixtures/middleware-app/src/services/Visits.js'

const appFolder = join(import.meta.dirname, 'fixtures/middleware-app')
let app: RunningApp

beforeAll(async () => {
  // Quiet, but the log lines still reach `LogManager.listen()`.
  const quiet = { skipEnvFile: false, quietLogs: true, database: async () => ({}) as never }
  app = (await startAppWith(join(appFolder, 'bootstrap/app.ts'), { port: 0 }, quiet)).app
})

afterAll(async () => {
  await app.close()
})

beforeEach(() => {
  ran.length = 0
  app.nest.get(Visits).labels.length = 0
})

/** A request like a tool (Insomnia, curl) sends it: no Origin, Referer or Sec-Fetch-Site. */
async function call(path: string, init: RequestInit = {}) {
  const response = await fetch(`${app.url}${path}`, init)
  const text = await response.text()
  return {
    status: response.status,
    body: response.headers.get('content-type')?.includes('json')
      ? JSON.parse(text)
      : text || undefined,
    after: response.headers.get('x-after'),
    headers: response.headers,
  }
}

describe('order', () => {
  test('global, then the api group, then the route’s own; after the controller in reverse', async () => {
    const response = await call('/api/trace')

    expect(response.body).toEqual({ trace: ['global', 'api', 'route'] })
    expect(response.after).toBe('route,api,global')
  })

  test('Route.group() middleware (outer group first) comes before the route’s, as written', async () => {
    const response = await call('/api/group/trace')

    expect(response.body).toEqual({ trace: ['global', 'api', 'outer', 'inner', 'one', 'two'] })
    expect(response.after).toBe('two,one,inner,outer,api,global')
  })

  test('routes/web.ts gets the web group, not the api group', async () => {
    const response = await call('/page')

    expect(response.body).toEqual({ trace: ['global', 'web'] })
  })

  test('global middleware runs for Nest’s own @Controller() classes; the file groups do not', async () => {
    const response = await call('/nest')

    expect(response.body).toEqual({ trace: ['global'] })
    expect(response.after).toBe('global')
  })

  test('global middleware does not run when no route matches (Nest’s 404)', async () => {
    const response = await call('/api/nothing-here')

    expect(response.status).toBe(404)
    expect(response.after).toBeNull()
    expect(app.nest.get(Visits).labels).toEqual([])
  })
})

describe('stopping a request', () => {
  test('abort() in a middleware: the controller does not run; Nest’s JSON for the status', async () => {
    const guest = await call('/api/reports', { headers: { 'X-User': 'Ada' } })

    expect(guest.status).toBe(402)
    expect(guest.body).toEqual({
      message: 'Please subscribe.',
      error: 'Payment Required',
      statusCode: 402,
    })
    // An error skips the code after `await next()`, so there is no X-After header.
    expect(guest.after).toBeNull()
    expect(ran).toEqual([])

    const subscriber = await call('/api/reports', { headers: { 'X-User': 'Ada', 'X-Plan': 'pro' } })
    expect(subscriber.status).toBe(200)
    expect(subscriber.body).toEqual({ reports: [] })
    expect(ran).toEqual(['reports'])
  })

  test('typed parameters reach handle(): [EnsureRole, "admin"]', async () => {
    const editor = await call('/api/admin', { headers: { 'X-Role': 'editor' } })
    expect(editor.status).toBe(403)
    expect(editor.body).toEqual({
      message: 'This action is unauthorized.',
      error: 'Forbidden',
      statusCode: 403,
    })

    const admin = await call('/api/admin', { headers: { 'X-Role': 'admin' } })
    expect(admin.status).toBe(200)
    expect(ran).toEqual(['admin'])
  })

  test('an early return: the middleware answers itself, without calling next()', async () => {
    const down = await call('/api/maintenance', { headers: { 'X-Maintenance': '1' } })

    expect(down.status).toBe(503)
    expect(down.body).toEqual({ message: 'Down for maintenance.' })
    expect(down.headers.get('retry-after')).toBe('60')
    // The outer middleware still run their "after" code on the early answer.
    expect(down.after).toBe('api,global')
    expect(ran).toEqual([])

    const up = await call('/api/maintenance')
    expect(up.status).toBe(200)
    expect(up.body).toEqual({ up: true })
  })

  test('a middleware that returns nothing is a 500 with a message that says the fix', async () => {
    const lines: string[] = []
    const stop = app.nest.get(LogManager).listen((line) => lines.push(line.message))
    try {
      const response = await call('/api/forgets')

      expect(response.status).toBe(500)
      expect(ran).toEqual(['forgets'])
      expect(lines.join('\n')).toContain(
        'ForgetsReturn: handle() returned nothing. Return the response: `return next()` to go on',
      )
    } finally {
      stop()
    }
  })

  test('a handle() without async that forgets to return: a 500, the process lives on', async () => {
    const rejections: unknown[] = []
    const onRejection = (reason: unknown) => rejections.push(reason)
    process.on('unhandledRejection', onRejection)
    const lines: string[] = []
    const stop = app.nest.get(LogManager).listen((line) => lines.push(line.message))
    try {
      // The controller is slow, then throws a 404: next()'s promise rejects later.
      const response = await call('/api/forgets-sync')

      expect(response.status).toBe(500)
      // Marg waited for the controller: nothing is left running after the answer.
      expect(ran).toEqual(['missing'])
      expect(lines.join('\n')).toContain('ForgetsReturnSync: handle() returned nothing.')
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(rejections).toEqual([])
      expect((await call('/api/trace')).status).toBe(200)
    } finally {
      process.off('unhandledRejection', onRejection)
      stop()
    }
  })
})

/** fetch() that gives up after 3 seconds, so a request that hangs fails the test. */
const soon = (path: string, headers: Record<string, string> = {}) =>
  call(path, { headers, redirect: 'manual', signal: AbortSignal.timeout(3_000) })

describe('when Nest owns the response', () => {
  const down = { 'X-Maintenance': '1' }

  test('@Res(): an early answer is sent; otherwise the controller answers itself', async () => {
    const early = await soon('/api/res', down)
    expect(early.status).toBe(503)
    expect(early.body).toEqual({ message: 'Down for maintenance.' })
    expect(ran).toEqual([])

    const normal = await soon('/api/res')
    expect(normal.status).toBe(200)
    expect(normal.body).toEqual({ raw: true })

    const traced = await soon('/api/res-traced')
    expect(traced.body).toEqual({ raw: true })
  })

  test('a global early answer in front of a Nest @Controller() with @Res()', async () => {
    const early = await soon('/nest/raw', { 'X-Global-Maintenance': '1' })
    expect(early.status).toBe(503)
    expect(early.body).toEqual({ message: 'Down for maintenance.' })

    expect((await soon('/nest/raw')).body).toEqual({ raw: true })
  })

  test('@Res({ passthrough: true }): both ways work', async () => {
    const early = await soon('/api/res-passthrough', down)
    expect(early.status).toBe(503)
    expect(early.body).toEqual({ message: 'Down for maintenance.' })

    const normal = await soon('/api/res-passthrough')
    expect(normal.status).toBe(200)
    expect(normal.body).toEqual({ passthrough: true })
    expect(normal.headers.get('x-own')).toBe('yes')
  })

  test('@Redirect(): the early answer, not the redirect; otherwise the redirect', async () => {
    const lines: string[] = []
    const stop = app.nest.get(LogManager).listen((line) => lines.push(line.message))
    try {
      const early = await soon('/api/redirect', down)
      expect(early.status).toBe(503)
      expect(early.body).toEqual({ message: 'Down for maintenance.' })

      const normal = await soon('/api/redirect')
      expect(normal.status).toBe(302)
      expect(normal.headers.get('location')).toBe('/api/trace')

      const traced = await soon('/api/redirect-traced')
      expect(traced.status).toBe(302)
      expect(traced.after).toBe('route,api,global')
      // Nothing was sent twice.
      expect(lines.filter((line) => /ERR_HTTP_HEADERS_SENT|headers/i.test(line))).toEqual([])
    } finally {
      stop()
    }
  })

  test('StreamableFile, @HttpCode() and @Header() with middleware', async () => {
    const file = await fetch(`${app.url}/api/file`)
    expect(await file.text()).toBe('hello file')
    expect(file.headers.get('x-after')).toBe('route,api,global')

    const accepted = await soon('/api/accepted')
    expect(accepted.status).toBe(202)
    expect(accepted.headers.get('x-own')).toBe('yes')
    expect(accepted.after).toBe('route,api,global')
  })

  test('@Sse(): global middleware runs, and the events still stream', async () => {
    const events = await fetch(`${app.url}/nest/events`)
    expect(await events.text()).toContain('data: one')
    expect(events.headers.get('x-after')).toBe('global')
  })

  test('a controller can return response(body, status) too', async () => {
    const made = await soon('/api/made')
    expect(made.status).toBe(201)
    expect(made.body).toEqual({ made: true })
    expect(made.headers.get('x-made')).toBe('yes')
  })
})

describe('auth and guest', () => {
  test('the same 401 and 403 as before', async () => {
    const guest = await call('/api/posts-for-users', { method: 'POST' })
    expect(guest.status).toBe(401)
    expect(guest.body).toEqual({ message: 'Unauthenticated.' })

    const user = await call('/api/guest-only', { headers: { 'X-User': 'Ada' } })
    expect(user.status).toBe(403)
    expect(user.body).toEqual({ message: 'Already authenticated.' })

    expect((await call('/api/guest-only')).status).toBe(200)
  })

  test('auth runs where it is written, between the other middleware', async () => {
    const before = await call('/api/before-auth')
    expect(before.status).toBe(401)
    expect(app.nest.get(Visits).labels).toEqual(['global', 'api', 'mine'])

    app.nest.get(Visits).labels.length = 0
    const after = await call('/api/after-auth')
    expect(after.status).toBe(401)
    expect(app.nest.get(Visits).labels).toEqual(['global', 'api'])
    expect(ran).toEqual([])
  })
})

describe('auth next to Nest guards that read request.user', () => {
  test('a method with its own @UseGuards(): auth still answers guests first (401, not 500)', async () => {
    const guest = await call('/api/role-guarded')
    expect(guest.status).toBe(401)
    expect(guest.body).toEqual({ message: 'Unauthenticated.' })

    const member = await call('/api/role-guarded', { headers: { 'X-User': 'Ada' } })
    expect(member.status).toBe(403)

    const admin = await call('/api/role-guarded', {
      headers: { 'X-User': 'Ada', 'X-User-Role': 'admin' },
    })
    expect(admin.status).toBe(200)
    expect(admin.body).toEqual({ admin: true })
  })
})

describe('next to the rest of Nest and Marg', () => {
  test('middleware runs before the request class is validated', async () => {
    // Invalid input (no title), but the middleware answers first.
    const down = await call('/api/posts', {
      method: 'POST',
      headers: { 'X-Maintenance': '1', 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(down.status).toBe(503)

    // 'auth' too: a guest gets 401, not 422.
    const guest = await call('/api/posts-for-users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(guest.status).toBe(401)

    const invalid = await call('/api/posts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(invalid.status).toBe(422)

    const valid = await call('/api/posts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"title":"Hello"}',
    })
    expect(valid.status).toBe(201)
    expect(valid.body).toEqual({ title: 'Hello' })
    expect(valid.after).toBe('api,global')
  })

  test('Nest’s own @UseGuards() still works; Nest runs guards before middleware', async () => {
    const denied = await call('/api/guarded', { headers: { 'X-Deny': '1' } })
    expect(denied.status).toBe(403)
    expect(app.nest.get(Visits).labels).toEqual([])

    const allowed = await call('/api/guarded')
    expect(allowed.body).toEqual({ trace: ['global', 'api', 'route'] })
  })

  test('constructor injection: middleware get their services, with no @Injectable()', () => {
    // Trace records into the Visits service Nest made for it.
    expect(app.nest.get(Trace)).toBeInstanceOf(Trace)
  })
})

describe('marg route:list', () => {
  test('shows each route’s middleware in the order it runs: class names and parameters', async () => {
    const routes = await listRoutes({ directory: appFolder, extension: '.ts' })
    const middleware = Object.fromEntries(
      routes.map((route) => [`${route.method} ${route.path}`, route.middleware.join(', ')]),
    )

    expect(middleware).toMatchObject({
      'GET /api/trace': 'Trace:global, GlobalMaintenance, Trace:api, Trace:route',
      'GET /api/group/trace':
        'Trace:global, GlobalMaintenance, Trace:api, Trace:outer, Trace:inner, Trace:one, Trace:two',
      'GET /api/reports': 'Trace:global, GlobalMaintenance, Trace:api, auth, EnsureSubscribed',
      'GET /api/admin': 'Trace:global, GlobalMaintenance, Trace:api, EnsureRole:admin',
      'GET /api/guarded': 'DenyGuard, Trace:global, GlobalMaintenance, Trace:api, Trace:route',
      'GET /nest': 'Trace:global, GlobalMaintenance',
      'GET /page': 'Trace:global, GlobalMaintenance, Trace:web',
    })
  })
})

describe('abort()', () => {
  const thrown = (status: number, message?: string) => {
    try {
      abort(status, message)
    } catch (error) {
      const http = error as { getStatus(): number; getResponse(): unknown }
      return { status: http.getStatus(), body: http.getResponse() }
    }
    throw new Error('abort() did not throw')
  }

  test('gives the JSON Marg gives elsewhere for that status', () => {
    expect(thrown(401)).toEqual({ status: 401, body: { message: 'Unauthenticated.' } })
    expect(thrown(404)).toEqual({ status: 404, body: { message: 'Not Found', statusCode: 404 } })
    expect(thrown(404, 'No such report.')).toEqual({
      status: 404,
      body: { message: 'No such report.', error: 'Not Found', statusCode: 404 },
    })
    expect(thrown(429)).toEqual({ status: 429, body: { message: 'Too Many Attempts.' } })
  })

  test('only takes error statuses', () => {
    expect(() => abort(302)).toThrow(
      'abort(302): the status must be an error status, from 400 to 599.',
    )
  })
})

describe('checked when the route file loads (for casts and plain JavaScript)', () => {
  class NotMiddleware {}
  class PageController {
    index() {
      return {}
    }
  }

  test('an unknown name or a class without handle() stops the app with a clear message', async () => {
    const withName = collectRoutes(async () => {
      Route.get('/x', [PageController, 'index']).middleware('admin' as never)
    })
    await expect(withName).rejects.toThrow(
      "A route file: unknown route middleware 'admin'. Use one of: auth, guest, or a middleware class.",
    )

    const withClass = collectRoutes(async () => {
      Route.group({ middleware: [NotMiddleware as never] }, () => {})
    })
    await expect(withClass).rejects.toThrow(
      'A route file: NotMiddleware is not middleware. Middleware is a class with a handle(request, next) method',
    )
  })
})
