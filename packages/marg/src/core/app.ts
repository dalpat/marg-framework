import type { ModuleMetadata } from '@nestjs/common'
import type { AuthorizationOptions } from '../auth/authorizer.js'
import { type CsrfOptions, checkCsrfOptions } from '../auth/csrf.js'
import type { AuthOptions } from '../auth/current-user.js'
import {
  type CheckedMiddleware,
  type MiddlewareEntry,
  toMiddlewareUses,
} from '../http/middleware.js'
import { checkErrorOptions, type ErrorClass, type ErrorOptions } from './errors.js'

/** Anything Nest accepts in a module's `imports`: a module class, a dynamic module, … */
export type NestModuleImport = NonNullable<ModuleMetadata['imports']>[number]

export interface AppOptions {
  /**
   * Extra Nest modules for the app, for example `GraphQLModule.forRoot({ … })`.
   * They work next to the module Marg builds from your controllers.
   */
  readonly imports?: readonly NestModuleImport[]

  /**
   * Who makes each request (`Auth.user()`, `this.user()` in requests). Login comes in a later
   * step; until then, a small hook: `auth: { user: (request) => … }`.
   */
  readonly auth?: AuthOptions

  /**
   * Policy checks for the whole app: `authorization: { before: (user, ability) => … }` runs
   * before every policy, like Laravel's `Gate::before` (for example, for a super-admin).
   */
  readonly authorization?: AuthorizationOptions

  /**
   * Middleware for many routes at once, run before a route's own (see `AppMiddleware`):
   * `middleware: { global: [LogRequests], api: [EnsureJson] }`.
   */
  readonly middleware?: AppMiddleware

  /**
   * The CSRF check (every request that uses cookies, except GET, HEAD and OPTIONS):
   * `csrf: { except: ['webhooks/*'] }` lists paths that skip it, like Laravel's `except`. Calls
   * from servers (webhooks) are best in `routes/api.ts`, which has no CSRF check.
   */
  readonly csrf?: CsrfOptions

  /**
   * How errors are reported and answered, like Laravel's `withExceptions()`:
   * `errors: { report: [[Error, (error, context) => …]], render: [[InvalidOrder, (error, request)
   * => response({ … }, 422)]], dontReport: [ClientDisconnected] }`. Entries match with `instanceof`.
   */
  readonly errors?: ErrorOptions
}

/**
 * Middleware for many routes, like Laravel's `withMiddleware()`. Each list runs in the order
 * written: `global`, then the route file's group (`api` or `web`), then `Route.group()`'s, then
 * the route's own `.middleware(…)`.
 */
export interface AppMiddleware<
  TGlobal extends readonly unknown[] = readonly MiddlewareEntry[],
  TApi extends readonly unknown[] = readonly MiddlewareEntry[],
  TWeb extends readonly unknown[] = readonly MiddlewareEntry[],
> {
  /**
   * Every request a controller answers: routes from route files, and Nest's own `@Controller()`
   * classes. Not requests no route matches (404), nor files from `public/`.
   */
  readonly global?: NoInfer<CheckedMiddleware<TGlobal>> & TGlobal
  /** The routes of `routes/api.ts`. */
  readonly api?: NoInfer<CheckedMiddleware<TApi>> & TApi
  /** The routes of `routes/web.ts`. */
  readonly web?: NoInfer<CheckedMiddleware<TWeb>> & TWeb
}

const margApp = Symbol.for('marg.app')

/** The description of an app, made by `createApp()` in `bootstrap/app.ts`. */
export interface MargApp {
  readonly [margApp]: true
  readonly options: AppOptions
}

/**
 * Describes the app. `bootstrap/app.ts` exports the result, and `marg serve` starts it.
 *
 * ```ts
 * // bootstrap/app.ts
 * import { createApp } from 'marg/core'
 *
 * export default createApp()
 * ```
 */
export function createApp<
  const TGlobal extends readonly unknown[] = [],
  const TApi extends readonly unknown[] = [],
  const TWeb extends readonly unknown[] = [],
  const TCsrfExcept extends readonly unknown[] = [],
  const TReport extends readonly ErrorClass[] = [],
  const TRender extends readonly ErrorClass[] = [],
>(
  options: Omit<AppOptions, 'errors'> & {
    readonly middleware?: AppMiddleware<TGlobal, TApi, TWeb>
    readonly csrf?: CsrfOptions<TCsrfExcept>
    readonly errors?: ErrorOptions<TReport, TRender>
  } = {},
): MargApp {
  const middleware = options.middleware ?? {}
  for (const list of ['global', 'api', 'web'] as const) {
    toMiddlewareUses(middleware[list] ?? [], `bootstrap/app.ts: middleware.${list}`)
  }
  checkCsrfOptions(options.csrf)
  checkErrorOptions(options.errors)
  return { [margApp]: true, options: options as AppOptions }
}

export function isMargApp(value: unknown): value is MargApp {
  return typeof value === 'object' && value !== null && margApp in value
}
