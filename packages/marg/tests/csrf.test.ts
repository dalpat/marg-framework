/**
 * `createApp({ csrf: { except } })`: the paths that skip the CSRF check (webhooks), like
 * Laravel's `except` list. Matching, the start-up check and the types. The requests themselves
 * are in auth.test.ts. `pnpm test` type-checks this file first: each @ts-expect-error must be one.
 */
import { describe, expect, test } from 'vitest'
import { CsrfExcept } from '../src/auth/csrf.js'
import { createApp } from '../src/core/index.js'

describe('csrf.except matching', () => {
  const except = new CsrfExcept(['webhooks/*', '/stripe/events/', 'hooks/*/ping'])

  test('real matches: with or without slashes, query string, trailing slash, any case', () => {
    for (const path of [
      '/webhooks/stripe',
      '/webhooks/stripe/payments',
      '/webhooks/stripe?signature=1',
      '/webhooks/stripe/',
      '/WEBHOOKS/Stripe', // Express routes paths case-insensitively: the same route
      '/stripe/events',
      '/stripe/events/',
      '/stripe/events?x=/account',
      '/hooks/github/ping',
      '/webhooks/caf%C3%A9',
    ]) {
      expect(except.matches(path), path).toBe(true)
    }
  })

  test('no sneaking past it: only real matches skip CSRF', () => {
    for (const path of [
      '/webhooks/stripe/../account',
      '/webhooks/./stripe',
      '/webhooks/%2e%2e/account',
      '/webhooks%2Fx',
      '/webhooks%2fx',
      '/webhooks/a%2F..%2Faccount',
      '/webhooks\\x',
      '/webhooksX',
      '/webhooks',
      '/webhooks/',
      '//webhooks/x',
      '/webhooks//x',
      '/account?next=/webhooks/x',
      '/account#/webhooks/x',
      '/stripe/events/more',
      '/stripe/eventsX',
      '/api/webhooks/x',
      '/xwebhooks/x',
      '/webhooks/%E0%A4%A',
      'webhooks/x',
    ]) {
      expect(except.matches(path), path).toBe(false)
    }
  })

  test('route paths, for marg route:list', () => {
    expect(except.matchesRoute('/webhooks/:provider')).toBe(true)
    expect(except.matchesRoute('/stripe/events')).toBe(true)
    expect(except.matchesRoute('/account')).toBe(false)
    expect(new CsrfExcept().matches('/webhooks/x')).toBe(false)
  })
})

describe('createApp({ csrf }) is checked at start-up', () => {
  test('every problem in one error', () => {
    expect(() =>
      createApp({
        csrf: { except: ['*', '', 42, 'webhooks/*?x=1', '/*/'] as never, exept: [] } as never,
      }),
    ).toThrow(
      [
        'bootstrap/app.ts: createApp({ csrf }) has 6 problems.',
        "  - csrf has an unknown key 'exept'. The only key is except.",
        "  - csrf.except has '*': it matches every path, so it would turn CSRF off for the whole app. Calls from servers (webhooks) belong in routes/api.ts, which has no CSRF check; or list only their paths, like 'webhooks/*'.",
        `  - csrf.except has "": an empty path. Remove it, or name the path, like 'webhooks/*'.`,
        "  - csrf.except has 42: a path is a string, like 'webhooks/*'.",
        "  - csrf.except has 'webhooks/*?x=1': a path has no query string, host or spaces, like 'webhooks/stripe'.",
        "  - csrf.except has '/*/': it matches every path, so it would turn CSRF off for the whole app. Calls from servers (webhooks) belong in routes/api.ts, which has no CSRF check; or list only their paths, like 'webhooks/*'.",
      ].join('\n'),
    )
    expect(() => createApp({ csrf: { except: 'webhooks/*' as never } })).toThrow(
      `bootstrap/app.ts: createApp({ csrf }) has a problem.\n  - csrf.except must be a list of paths, like ['webhooks/*'], got "webhooks/*"`,
    )
    expect(() => createApp({ csrf: { except: ['webhooks/*', 'stripe/*'] } })).not.toThrow()
    expect(() => createApp({ csrf: {} })).not.toThrow()
  })
})

// Never runs: it only needs to compile.
function csrfExceptIsTyped() {
  createApp({ csrf: { except: ['webhooks/*', '/stripe/events'] } })
  createApp({
    csrf: {
      except: [
        'webhooks/*',
        // @ts-expect-error it would turn CSRF off for every path
        '*',
        // @ts-expect-error an empty path
        '',
        // @ts-expect-error a path is a string
        42,
      ],
    },
  })
  // @ts-expect-error the key is `except`
  createApp({ csrf: { exept: ['webhooks/*'] } })
  const fromVariable: string[] = ['webhooks/*']
  createApp({ csrf: { except: fromVariable } })
}

test('the types compile (see csrfExceptIsTyped)', () => {
  expect(typeof csrfExceptIsTyped).toBe('function')
})
