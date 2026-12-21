/**
 * The types of `createApp({ errors })`, as an app sees them. `pnpm test` type-checks this file
 * first; the function below never runs (it only needs to compile, and each @ts-expect-error must
 * be one).
 */
import { expect, expectTypeOf, test } from 'vitest'
import { createApp, type ErrorContext, type ErrorOptions } from '../src/core/index.js'
import { type Request, type Response, response } from '../src/http/index.js'

class QuotaExceeded extends Error {
  constructor(readonly limit: number) {
    super('The quota is used up.')
  }
}
class DailyQuotaExceeded extends QuotaExceeded {
  readonly period = 'day'
}

function errorEntriesAreTyped() {
  createApp({
    errors: {
      report: [
        [
          QuotaExceeded,
          (error) => {
            expectTypeOf(error).toEqualTypeOf<QuotaExceeded>()
            expectTypeOf(error.limit).toBeNumber()
          },
        ],
        [DailyQuotaExceeded, (error) => expectTypeOf(error.period).toBeString()],
        [
          QuotaExceeded,
          (_error, context) => {
            expectTypeOf(context).toEqualTypeOf<ErrorContext>()
            expectTypeOf(context.requestId).toEqualTypeOf<string | undefined>()
          },
        ],
        [Error, async (error) => expectTypeOf(error).toEqualTypeOf<Error>()],
      ],
      render: [
        [
          QuotaExceeded,
          (error, request) => {
            expectTypeOf(request).toEqualTypeOf<Request>()
            return response({ message: error.message }, 409)
          },
        ],
        [DailyQuotaExceeded, () => undefined],
        [Error, async () => response({ message: 'Later' }, 503)],
      ],
      dontReport: [DailyQuotaExceeded, QuotaExceeded],
    },
  })

  createApp({
    errors: {
      // @ts-expect-error: QuotaExceeded has no `period`
      report: [[QuotaExceeded, (error) => error.period]],
    },
  })
  createApp({
    errors: {
      // @ts-expect-error: a render hook gives a response (or undefined), not a plain object
      render: [[QuotaExceeded, () => ({ message: 'no' })]],
    },
  })
  createApp({
    errors: {
      // @ts-expect-error: an entry starts with an error class
      report: [['QuotaExceeded', () => {}]],
    },
  })
  createApp({
    errors: {
      // @ts-expect-error: dontReport lists classes
      dontReport: ['DailyQuotaExceeded'],
    },
  })

  // Entries kept in a variable are checked too.
  const report = [[QuotaExceeded, (error: QuotaExceeded) => error.limit]] as const
  createApp({ errors: { report } })
  const options: ErrorOptions = { dontReport: [DailyQuotaExceeded] }
  createApp({ errors: options })
  expectTypeOf<ReturnType<typeof response>>().toEqualTypeOf<Response>()
}

test('the type checks compile', () => {
  expect(errorEntriesAreTyped).toBeTypeOf('function')
})
