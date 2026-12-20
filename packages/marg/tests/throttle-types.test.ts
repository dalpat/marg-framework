/**
 * The types of rate limits, as an app sees them. `pnpm test` type-checks this file first; the
 * functions below never run (they only need to compile, and each @ts-expect-error must be one).
 */
import { expect, expectTypeOf, test } from 'vitest'
import { createApp } from '../src/core/index.js'
import {
  type CheckedMiddleware,
  type MiddlewareEntry,
  type MiddlewareError,
  type Request,
  Route,
  Throttle,
} from '../src/http/index.js'
import { TraceController } from './fixtures/middleware-app/src/http/controllers/TraceController.js'
import { EnsureRole } from './fixtures/middleware-app/src/http/middleware/EnsureRole.js'

const apiLimit = Throttle.perMinute(60)

function throttleGoesWhereMiddlewareGoes() {
  const route = Route.get('/trace', [TraceController, 'index'])

  route.middleware(Throttle.perMinute(60))
  route.middleware('auth', apiLimit, [EnsureRole, 'admin'])
  route.middleware(Throttle.perMinute(10).and(Throttle.perDay(100)))
  route.middleware(Throttle.per(5, '10 minutes'), Throttle.per(5, 30), Throttle.perSecond(1))
  route.middleware(Throttle.perHour(100).by((request: Request) => request.header('x-team') ?? ''))
  route.middleware(Throttle.perMinute(10).bucket('uploads'), Throttle.perMinute(100).global())

  Route.group({ middleware: [apiLimit, 'auth'] }, () => {})
  createApp({
    middleware: {
      global: [Throttle.perSecond(100)],
      api: [apiLimit],
      web: [Throttle.perMinute(5)],
    },
  })
  const list: MiddlewareEntry[] = ['auth', apiLimit]
  Route.group({ middleware: list }, () => {})
}

function onlyThrottleValues() {
  const route = Route.get('/trace', [TraceController, 'index'])

  route.middleware(apiLimit)
  // @ts-expect-error Laravel's string: a rate limit is a value
  route.middleware('throttle:60,1')
  route.middleware(apiLimit)
  // @ts-expect-error not the class: a value made by Throttle.perMinute(…)
  route.middleware(Throttle)
  route.middleware(apiLimit)
  // @ts-expect-error a plain object that looks like one is not a Throttle
  route.middleware({ and: apiLimit.and, by: apiLimit.by })
  route.middleware(apiLimit)
  // @ts-expect-error a Throttle takes no parameters
  route.middleware([apiLimit, 60])

  Throttle.per(5, '10 minutes')
  // @ts-expect-error a typo in the window
  Throttle.per(5, '10 minuts')
  Throttle.perMinute(10).by(() => 'key')
  // @ts-expect-error the key comes from a function
  Throttle.perMinute(10).by('key')
}

function errorsNameTheFix() {
  type Laravel = CheckedMiddleware<readonly ['throttle:60,1']>
  expectTypeOf<Laravel>().toEqualTypeOf<
    readonly [MiddlewareError<'A rate limit is a value: Throttle.perMinute(60), from marg/http.'>]
  >()
  type Value = CheckedMiddleware<readonly [Throttle]>
  expectTypeOf<Value>().toEqualTypeOf<readonly [Throttle]>()
}

test('throttle types compile (see the functions above)', () => {
  expect(throttleGoesWhereMiddlewareGoes).toBeTypeOf('function')
  expect(onlyThrottleValues).toBeTypeOf('function')
  expect(errorsNameTheFix).toBeTypeOf('function')
})
