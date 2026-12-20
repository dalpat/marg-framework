import { type IncomingHttpHeaders, STATUS_CODES } from 'node:http'
import { HttpException, UnauthorizedException } from '@nestjs/common'
import { AuthorizationException, unauthorizedMessage } from '../auth/responses.js'
import { TooManyRequestsException } from './exceptions.js'
import { describeThrottle, isThrottle, type Throttle } from './throttle.js'

/**
 * The HTTP request a middleware gets. It is Express's request, the same object Nest's `@Req()`
 * gives; these are the parts most middleware need. The user is `Auth.user()`.
 */
export interface Request {
  /** `GET`, `POST`, … */
  readonly method: string
  /** The path, like `/api/posts/1`. */
  readonly path: string
  /** The path and query string as the client sent them, like `/api/posts?page=2`. */
  readonly originalUrl: string
  readonly headers: IncomingHttpHeaders
  /** The route parameters: `{ post: '1' }` for `/posts/:post`. */
  readonly params: Readonly<Record<string, string>>
  /** The query string values: `?page=2` is `{ page: '2' }`. */
  readonly query: Readonly<Record<string, unknown>>
  /** The JSON (or form) body. Not validated yet: middleware runs before request classes. */
  readonly body: unknown
  /** The client's IP address (see `TRUSTED_PROXIES`). */
  readonly ip: string | undefined
  /** A header's value: `request.header('X-Tenant')`. */
  header(name: string): string | undefined
}

/**
 * The response a middleware gets from `await next()`, or makes itself with `response()`. Change
 * it before returning it: `response.header('X-Frame-Options', 'DENY')`.
 */
export class Response {
  /** Headers to add to the response. */
  readonly headers: Record<string, string> = {}

  constructor(
    /** What the controller returned (sent as JSON, like a controller's return value). */
    public body: unknown = undefined,
    /** The HTTP status, like 200. */
    public status = 200,
  ) {}

  /** Sets a header: `response.header('X-Frame-Options', 'DENY')`. Returns the response. */
  header(name: string, value: string | number): this {
    this.headers[name] = String(value)
    return this
  }
}

/**
 * A new response, for a middleware that answers without calling `next()` (the controller does not
 * run): `return response({ message: 'Down for maintenance.' }, 503)`.
 */
export function response(body?: unknown, status = 200): Response {
  return new Response(body, status)
}

/** Runs the rest of the middleware, then the controller, and gives its response. */
export type Next = () => Promise<Response>

/**
 * Middleware: a plain class with `handle(request, next)`, in `src/http/middleware/`. Constructor
 * injection works, with no `@Injectable()`.
 *
 * ```ts
 * export class EnsureSubscribed {
 *   constructor(private billing: BillingService) {}
 *
 *   async handle(request: Request, next: Next) {
 *     if (!(await this.billing.isSubscribed(Auth.user()))) abort(402, 'Please subscribe.')
 *     const response = await next()
 *     // code here runs after the controller
 *     return response
 *   }
 * }
 * ```
 *
 * Parameters after `next` come from the route: `.middleware([EnsureRole, 'admin'])` for
 * `handle(request, next, role: Role)`.
 */
export interface Middleware {
  handle(request: Request, next: Next, ...parameters: never[]): Response | Promise<Response>
}

/** A middleware class: `EnsureSubscribed`. */
export type MiddlewareClass = new (...args: never[]) => Middleware

/**
 * Built-in middleware, by name (rate limits are values: `Throttle.perMinute(60)`):
 * - `'auth'`: only logged-in users (a session cookie or a Bearer token); guests get 401
 *   `{ "message": "Unauthenticated." }`.
 * - `'guest'`: only guests (like Laravel's `RedirectIfAuthenticated`); a logged-in user gets 403
 *   `{ "message": "Already authenticated." }`.
 */
export type RouteMiddleware = 'auth' | 'guest'

/** The built-in middleware names. @internal */
export const routeMiddlewareNames: readonly RouteMiddleware[] = ['auth', 'guest']

/**
 * One middleware, as a route, a group or `createApp()` lists it: a built-in name (`'auth'`), a
 * rate limit (`Throttle.perMinute(60)`), a class (`EnsureSubscribed`), or a class and its
 * parameters (`[EnsureRole, 'admin']`).
 */
export type MiddlewareEntry =
  | RouteMiddleware
  | Throttle
  | MiddlewareClass
  | readonly [middleware: MiddlewareClass, ...parameters: unknown[]]

/** The parameters a middleware class's `handle` takes after `request` and `next`. */
export type MiddlewareParameters<TMiddleware> = TMiddleware extends new (
  ...args: never[]
) => { handle(request: never, next: never, ...parameters: infer TParameters): unknown }
  ? TParameters
  : never

/**
 * What TypeScript shows for a wrong middleware entry: what is wrong, and (when it knows) how to
 * write it, like `[EnsureRole, role: Role]`.
 */
export interface MiddlewareError<TMessage extends string, TExpected = never> {
  readonly error: TMessage
  readonly expected: TExpected
}

/** True for the parameters of the general `MiddlewareClass` (`never[]`), not of a real class. */
type IsGeneral<TParameters extends readonly unknown[]> = number extends TParameters['length']
  ? TParameters extends readonly never[]
    ? true
    : false
  : false

/**
 * An entry as written, if it is right; else a `MiddlewareError`. A class whose `handle` needs
 * more parameters can't be given bare, and the parameters of `[EnsureRole, 'admin']` must fit
 * `handle(request, next, role: Role)`.
 */
type CheckedEntry<TEntry> = TEntry extends RouteMiddleware | Throttle
  ? TEntry
  : TEntry extends `throttle${string}`
    ? MiddlewareError<'A rate limit is a value: Throttle.perMinute(60), from marg/http.'>
    : TEntry extends string
      ? MiddlewareError<`'${TEntry}' is not a built-in middleware. Use 'auth', 'guest' or a middleware class.`>
      : TEntry extends MiddlewareClass
        ? [] extends MiddlewareParameters<TEntry>
          ? TEntry
          : MiddlewareError<
              'This middleware needs parameters. Write it as:',
              readonly [TEntry, ...MiddlewareParameters<TEntry>]
            >
        : TEntry extends readonly [infer TClass extends MiddlewareClass, ...unknown[]]
          ? IsGeneral<MiddlewareParameters<TClass>> extends true
            ? TEntry // only the general type is known (a `MiddlewareEntry[]` list)
            : TEntry extends readonly [TClass, ...MiddlewareParameters<TClass>]
              ? TEntry
              : MiddlewareError<
                  'The parameters do not fit handle(). Write it as:',
                  readonly [TClass, ...MiddlewareParameters<TClass>]
                >
          : MiddlewareError<'Not middleware. Middleware is a class whose handle(request: Request, next: Next) returns the response: `return next()`.'>

/**
 * A middleware list, checked by TypeScript. Use it as `NoInfer<CheckedMiddleware<T>> & T`, with
 * `const T extends readonly unknown[]`: T is the list as written; each wrong entry becomes a
 * `MiddlewareError` that says what is wrong. A list in a variable (`[typeof EnsureRole, string][]`)
 * is checked by its entry type.
 */
export type CheckedMiddleware<TList extends readonly unknown[]> = number extends TList['length']
  ? readonly CheckedEntry<TList[number]>[]
  : { readonly [Index in keyof TList]: CheckedEntry<TList[Index]> }

/** One middleware, ready to run: what to run, and its parameters. @internal */
export interface MiddlewareUse {
  readonly middleware: RouteMiddleware | Throttle | MiddlewareClass
  readonly parameters: readonly unknown[]
}

/**
 * Checks entries (for apps without TypeScript's check, or with a cast) and gives them ready to
 * run. `where` names the place for messages, like `routes/api.ts`. @internal
 */
export function toMiddlewareUses(entries: readonly unknown[], where: string): MiddlewareUse[] {
  return entries.map((entry) => {
    if (isThrottle(entry)) return { middleware: entry, parameters: [] }
    const [middleware, ...parameters] = Array.isArray(entry) ? entry : [entry]
    if (isThrottle(middleware)) {
      throw new Error(
        `${where}: ${describeThrottle(middleware)} takes no parameters. List it as it is: ` +
          '`.middleware(Throttle.perMinute(60))`.',
      )
    }
    if (typeof middleware === 'string') {
      if (middleware.startsWith('throttle')) {
        throw new Error(
          `${where}: '${middleware}' is not a built-in middleware. A rate limit is a value: ` +
            '`Throttle.perMinute(60)`, from marg/http.',
        )
      }
      if (!(routeMiddlewareNames as readonly string[]).includes(middleware)) {
        throw new Error(
          `${where}: unknown route middleware '${middleware}'. Use one of: ` +
            `${routeMiddlewareNames.join(', ')}, or a middleware class.`,
        )
      }
      if (parameters.length > 0) {
        throw new Error(`${where}: the '${middleware}' middleware takes no parameters.`)
      }
      return { middleware: middleware as RouteMiddleware, parameters }
    }
    if (!isMiddlewareClass(middleware)) {
      const name = typeof middleware === 'function' ? middleware.name : String(middleware)
      throw new Error(
        `${where}: ${name} is not middleware. Middleware is a class with a ` +
          'handle(request, next) method: `async handle(request: Request, next: Next) { return next() }`.',
      )
    }
    return { middleware, parameters }
  })
}

function isMiddlewareClass(value: unknown): value is MiddlewareClass {
  return (
    typeof value === 'function' &&
    typeof (value.prototype as Partial<Middleware> | undefined)?.handle === 'function'
  )
}

/**
 * `auth`, `EnsureSubscribed`, `EnsureRole:admin` (like Laravel's `role:admin`),
 * `Throttle:60/minute`. @internal
 */
export function describeMiddleware({ middleware, parameters }: MiddlewareUse) {
  if (isThrottle(middleware)) return describeThrottle(middleware)
  const name = typeof middleware === 'string' ? middleware : middleware.name
  if (parameters.length === 0) return name
  const shown = parameters.map((parameter) =>
    typeof parameter === 'string' ? parameter : JSON.stringify(parameter),
  )
  return `${name}:${shown.join(',')}`
}

/**
 * Stops the request with an HTTP error, like Laravel's `abort()`: `abort(403)`,
 * `abort(402, 'Please subscribe.')`. It throws Nest's `HttpException`, with the JSON Marg gives
 * for that status elsewhere:
 *
 * - 401: `{ "message": "Unauthenticated." }` (like the `auth` middleware)
 * - 403: `{ "message": "This action is unauthorized.", "error": "Forbidden", "statusCode": 403 }`
 *   (like a policy's denial)
 * - 429: `{ "message": "Too Many Attempts." }`
 * - others: Nest's, like `{ "message": "Please subscribe.", "error": "Payment Required", "statusCode": 402 }`
 */
export function abort(status: number, message?: string): never {
  if (!Number.isInteger(status) || status < 400 || status > 599) {
    throw new Error(`abort(${status}): the status must be an error status, from 400 to 599.`)
  }
  if (status === 401) throw new UnauthorizedException({ message: message ?? 'Unauthenticated.' })
  if (status === 403) throw new AuthorizationException(message ?? unauthorizedMessage)
  if (status === 429) throw new TooManyRequestsException(message)
  const error = STATUS_CODES[status] ?? 'Error'
  const body =
    message === undefined || message === ''
      ? HttpException.createBody(null, error, status)
      : HttpException.createBody(message, error, status)
  throw new HttpException(body, status)
}
