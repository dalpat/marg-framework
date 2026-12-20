/**
 * The types of middleware, as an app sees them. `pnpm test` type-checks this file first; the
 * functions below never run (they only need to compile, and each @ts-expect-error must be one).
 */
import { expect, expectTypeOf, test } from 'vitest'
import { createApp } from '../src/core/index.js'
import {
  abort,
  type CheckedMiddleware,
  type MiddlewareEntry,
  type MiddlewareError,
  type MiddlewareParameters,
  type Next,
  type Request,
  type Response,
  Route,
} from '../src/http/index.js'
import { TraceController } from './fixtures/middleware-app/src/http/controllers/TraceController.js'
import { EnsureRole, type Role } from './fixtures/middleware-app/src/http/middleware/EnsureRole.js'
import { EnsureSubscribed } from './fixtures/middleware-app/src/http/middleware/EnsureSubscribed.js'
import { Maintenance } from './fixtures/middleware-app/src/http/middleware/Maintenance.js'
import { Trace } from './fixtures/middleware-app/src/http/middleware/Trace.js'

/** Not middleware: no handle(). */
class NotMiddleware {
  run() {}
}

/** handle() with the wrong request type. */
class WrongRequest {
  handle(request: string, next: Next) {
    return request === '' ? next() : next()
  }
}

/** An optional parameter: it may be attached bare, or with the parameter. */
class Throttle {
  handle(_request: Request, next: Next, perMinute = 60) {
    return perMinute > 0 ? next() : next()
  }
}

/** Forgets to return the response (async): handle() gives Promise<void>. */
class ForgetsAsync {
  async handle(_request: Request, next: Next) {
    await next()
  }
}

/** Forgets to return the response (no async): handle() gives void. */
class ForgetsSync {
  handle(_request: Request, next: Next) {
    next()
  }
}

// Each failing line has a passing line next to it, and lists put each entry on its own line:
// an error on a valid entry would be an error the test does not expect, so tsc fails.

function routeMiddlewareIsTyped() {
  const route = Route.get('/trace', [TraceController, 'index'])

  route.middleware('auth', EnsureSubscribed, 'guest', Maintenance)
  route.middleware([EnsureRole, 'admin'], [Trace, 'any label'])
  route.middleware(Throttle, [Throttle, 10])

  route.middleware('guest')
  // @ts-expect-error 'admin' is not a built-in middleware (use a class)
  route.middleware('admin')
  route.middleware([EnsureRole, 'editor'])
  // @ts-expect-error 'boss' is not a Role
  route.middleware([EnsureRole, 'boss'])
  // @ts-expect-error EnsureRole needs its role
  route.middleware([EnsureRole])
  // @ts-expect-error EnsureRole can't be attached bare: handle() needs a role
  route.middleware(EnsureRole)
  route.middleware([Maintenance])
  // @ts-expect-error Maintenance takes no parameters
  route.middleware([Maintenance, 'x'])
  // @ts-expect-error a parameter of the wrong type
  route.middleware([Throttle, 'ten'])
  // @ts-expect-error no handle() method
  route.middleware(NotMiddleware)
  // @ts-expect-error handle() must take the request
  route.middleware(WrongRequest)
  route.middleware(Maintenance)
  // @ts-expect-error handle() must return the response (async, forgot `return`)
  route.middleware(ForgetsAsync)
  // @ts-expect-error handle() must return the response (no async, forgot `return`)
  route.middleware(ForgetsSync)
}

function groupMiddlewareIsTyped() {
  Route.group({ prefix: '/admin', middleware: ['auth', [EnsureRole, 'editor']] }, () => {})
  Route.group({ prefix: '/admin' }, () => {})

  Route.group(
    {
      middleware: [
        'auth',
        [EnsureRole, 'editor'],
        // @ts-expect-error 'boss' is not a Role
        [EnsureRole, 'boss'],
        Maintenance,
        // @ts-expect-error EnsureRole needs its role
        EnsureRole,
        // @ts-expect-error 'admin' is not a built-in middleware
        'admin',
      ],
    },
    () => {},
  )
}

function appMiddlewareIsTyped() {
  createApp({
    middleware: { global: [Maintenance], api: ['auth', [EnsureRole, 'admin']], web: [] },
  })
  createApp({ middleware: {} })
  createApp()

  createApp({
    middleware: {
      global: [
        Maintenance,
        // @ts-expect-error EnsureRole can't be global without its role
        EnsureRole,
      ],
      api: [
        Maintenance,
        // @ts-expect-error Maintenance takes no parameters
        [Maintenance, 1],
        [EnsureRole, 'admin'],
        // @ts-expect-error 'boss' is not a Role
        [EnsureRole, 'boss'],
      ],
      web: [
        'guest',
        // @ts-expect-error 'admin' is not a built-in middleware
        'admin',
      ],
    },
  })
}

function listsInVariablesAreChecked() {
  const roles: [typeof EnsureRole, Role][] = [[EnsureRole, 'admin']]
  const strings: [typeof EnsureRole, string][] = [[EnsureRole, 'boss']]
  const any: MiddlewareEntry[] = ['auth', Maintenance]
  const shared = ['auth', [EnsureRole, 'admin']] as const

  Route.group({ middleware: roles }, () => {})
  // @ts-expect-error a string is not a Role
  Route.group({ middleware: strings }, () => {})
  Route.group({ middleware: any }, () => {})
  Route.group({ middleware: shared }, () => {})
  createApp({ middleware: { api: roles } })
  // @ts-expect-error a string is not a Role
  createApp({ middleware: { api: strings } })
}

function errorsNameTheCause() {
  type Wrong = CheckedMiddleware<readonly [readonly [typeof EnsureRole, 'boss']]>
  expectTypeOf<Wrong>().toEqualTypeOf<
    readonly [
      MiddlewareError<
        'The parameters do not fit handle(). Write it as:',
        readonly [typeof EnsureRole, role: Role]
      >,
    ]
  >()
  type Unknown = CheckedMiddleware<readonly ['admin']>
  expectTypeOf<Unknown>().toEqualTypeOf<
    readonly [
      MiddlewareError<"'admin' is not a built-in middleware. Use 'auth', 'guest' or a middleware class.">,
    ]
  >()
}

function partsAreTyped(request: Request, next: Next) {
  expectTypeOf(next).returns.resolves.toEqualTypeOf<Response>()
  expectTypeOf(request.header('x-tenant')).toEqualTypeOf<string | undefined>()
  expectTypeOf(abort).returns.toBeNever()
  expectTypeOf<MiddlewareParameters<typeof EnsureRole>>().toEqualTypeOf<[role: Role]>()
  expectTypeOf<MiddlewareParameters<typeof Maintenance>>().toEqualTypeOf<[]>()
}

test('middleware types compile (see the functions above)', () => {
  expect(routeMiddlewareIsTyped).toBeTypeOf('function')
  expect(groupMiddlewareIsTyped).toBeTypeOf('function')
  expect(appMiddlewareIsTyped).toBeTypeOf('function')
  expect(listsInVariablesAreChecked).toBeTypeOf('function')
  expect(errorsNameTheCause).toBeTypeOf('function')
  expect(partsAreTyped).toBeTypeOf('function')
})
