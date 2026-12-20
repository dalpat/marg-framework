/**
 * Rate limits for routes, as values: `Throttle.perMinute(60)`. Attached wherever middleware goes.
 * The counts live in the cache, through `RateLimiter` (`CACHE_LIMITER` picks the store).
 */
import { createHash } from 'node:crypto'
import type { TimeUnit } from '../cache/lifetime.js'
import { lifetimeSeconds } from '../cache/lifetime.js'
import type { RateLimiterManager } from '../cache/rate-limiter.js'
import { currentTime } from '../core/clock.js'
import { TooManyRequestsException } from './exceptions.js'
import type { Next, Request, Response } from './middleware.js'

/** How long a window lasts: `'5 minutes'`, `'1 hour'`, or seconds. */
export type ThrottleWindow = number | `${number} ${TimeUnit}`

/** Who a count is for, from the request: `(request) => request.header('x-api-key') ?? ''`. */
export type ThrottleKey = (request: Request) => string | number | Promise<string | number>

/** One window of a limit: `max` requests per `seconds`. */
interface Window {
  readonly max: number
  readonly seconds: number
  /** `minute`, `5 minutes`: for `marg route:list`. */
  readonly label: string
}

/** One window's count for one request. */
interface Count {
  readonly window: Window
  readonly key: string
}

interface Parts {
  readonly windows: readonly Window[]
  readonly by: ThrottleKey | undefined
  readonly bucket: string | undefined
  readonly global: boolean
}

/** Marks a Throttle, also across two copies of Marg. */
const throttleMark = Symbol.for('marg.throttle')

/**
 * A rate limit, like Laravel's `throttle` middleware. Attach it where middleware goes:
 *
 * ```ts
 * Route.post('/messages', [MessageController, 'store']).middleware(Throttle.perMinute(60))
 * Route.post('/uploads', [UploadController, 'store']).middleware(
 *   Throttle.perMinute(10).and(Throttle.perDay(100)),
 * )
 * createApp({ middleware: { api: [Throttle.perMinute(60)] } }) // every API route
 * ```
 *
 * Each request counts for the logged-in user, else for the client's IP (see `TRUSTED_PROXIES`).
 * Over the limit: 429 `{ "message": "Too Many Attempts." }` with `Retry-After` and
 * `X-RateLimit-Reset`. Every answer has `X-RateLimit-Limit` and `X-RateLimit-Remaining`.
 *
 * One counter per value: the routes that use the same value share it. A value is immutable:
 * each method gives a new one.
 */
export class Throttle {
  private readonly parts: Parts

  private constructor(parts: Parts) {
    this.parts = parts
    Object.defineProperty(this, throttleMark, { value: true })
  }

  /** `max` requests a second. */
  static perSecond(max: number): Throttle {
    return Throttle.make('perSecond', max, 1, 'second')
  }

  /** `max` requests a minute. */
  static perMinute(max: number): Throttle {
    return Throttle.make('perMinute', max, 60, 'minute')
  }

  /** `max` requests an hour. */
  static perHour(max: number): Throttle {
    return Throttle.make('perHour', max, 3600, 'hour')
  }

  /** `max` requests a day. */
  static perDay(max: number): Throttle {
    return Throttle.make('perDay', max, 86_400, 'day')
  }

  /** `max` requests per window: `Throttle.per(5, '10 minutes')`, or seconds: `Throttle.per(5, 30)`. */
  static per(max: number, window: ThrottleWindow): Throttle {
    let seconds: number
    try {
      seconds = lifetimeSeconds(window)
    } catch {
      seconds = Number.NaN
    }
    if (!Number.isInteger(seconds) || seconds < 1) {
      throw new TypeError(
        `Throttle.per(${max}, ${JSON.stringify(window)}): the window must be a whole number of ` +
          "seconds, 1 or more, like '10 minutes' or 30.",
      )
    }
    return Throttle.make('per', max, seconds, typeof window === 'number' ? `${seconds}s` : window)
  }

  private static make(method: string, max: number, seconds: number, label: string) {
    if (!Number.isInteger(max) || max < 1) {
      throw new TypeError(
        `Throttle.${method}(${max}): the limit must be a whole number of 1 or more.`,
      )
    }
    return new Throttle({
      windows: [{ max, seconds, label }],
      by: undefined,
      bucket: undefined,
      global: false,
    })
  }

  /**
   * Another window that must pass too: `Throttle.perMinute(10).and(Throttle.perDay(100))`.
   * Set `.by()`, `.bucket()` and `.global()` on the whole limit, after the `.and()`.
   */
  and(other: Throttle): Throttle {
    const theirs = throttleParts(other)
    if (theirs.by !== undefined || theirs.bucket !== undefined || theirs.global) {
      throw new TypeError(
        'Throttle: set .by(), .bucket() and .global() on the whole limit, after .and(): ' +
          'Throttle.perMinute(10).and(Throttle.perDay(100)).by(…)',
      )
    }
    for (const window of theirs.windows) {
      if (this.parts.windows.some((mine) => mine.seconds === window.seconds)) {
        throw new TypeError(
          `Throttle: two limits for the same window (${window.label}). Keep one of them.`,
        )
      }
    }
    return new Throttle({ ...this.parts, windows: [...this.parts.windows, ...theirs.windows] })
  }

  /**
   * Counts per this key instead of per user or IP:
   * `Throttle.perMinute(100).by(() => Auth.user()?.teamId ?? 0)`. Never key on a value the
   * client chooses (a header, the body): it could pick a new key each time and skip the limit.
   */
  by(key: ThrottleKey): Throttle {
    if (typeof key !== 'function') {
      throw new TypeError('Throttle.by() needs a function: .by((request) => …)')
    }
    return new Throttle({ ...this.parts, by: key, global: false })
  }

  /**
   * Names the counter: every limit with this name counts in the same place, and the count lives
   * on when routes change. `Throttle.perMinute(10).bucket('uploads')`.
   */
  bucket(name: string): Throttle {
    if (typeof name !== 'string' || name.trim() === '') {
      throw new TypeError("Throttle.bucket() needs a name: .bucket('uploads')")
    }
    return new Throttle({ ...this.parts, bucket: name })
  }

  /** One counter for everyone (not per user or IP): `Throttle.perSecond(100).global()`. */
  global(): Throttle {
    return new Throttle({ ...this.parts, by: undefined, global: true })
  }

  /** `Throttle:60/minute`, as `marg route:list` shows it. */
  toString(): string {
    return describeThrottle(this)
  }
}

/** True for a `Throttle` value. @internal */
export function isThrottle(value: unknown): value is Throttle {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<symbol, unknown>)[throttleMark] === true
  )
}

function throttleParts(throttle: Throttle): Parts {
  return (throttle as unknown as { parts: Parts }).parts
}

/**
 * `Throttle:60/minute`, `Throttle:10/minute+100/day`, with `(by)`, `(global)` or
 * `(bucket uploads)` after it. @internal
 */
export function describeThrottle(throttle: Throttle): string {
  const parts = throttleParts(throttle)
  const windows = parts.windows.map((window) => `${window.max}/${window.label}`).join('+')
  const extras = [
    ...(parts.bucket === undefined ? [] : [`bucket ${parts.bucket}`]),
    ...(parts.global ? ['global'] : []),
    ...(parts.by === undefined ? [] : ['by']),
  ]
  return `Throttle:${windows}${extras.length === 0 ? '' : ` (${extras.join(', ')})`}`
}

/** What a limit is, for its counter's name: `60/60s`, `10/60s+100/86400s`. */
function definition(parts: Parts) {
  const key = parts.global ? 'global' : parts.by === undefined ? 'user-or-ip' : 'by'
  return `${parts.windows.map((window) => `${window.max}/${window.seconds}s`).join('+')} ${key}`
}

/** One place a list of middleware is attached: `api` (bootstrap/app.ts), `POST /api/messages`. */
export interface MiddlewarePlace {
  readonly place: string
  readonly entries: readonly unknown[]
}

/**
 * The counter name of every Throttle value, stable across processes and restarts (an object's
 * identity is not). The rule:
 *
 * - `.bucket('name')`: the name.
 * - Else the first place the value is attached, in this order: `global`, `api`, `web` (the lists
 *   in bootstrap/app.ts), then each route in route-file order (`POST /api/messages`, for the
 *   route's `Route.group()` lists and its own); plus the value's limits (`60/60s`), and a number
 *   when one place has more than one value with the same limits.
 *
 * The same value attached in more places shares the counter of its first place. @internal
 */
export function throttleCounters(places: readonly MiddlewarePlace[]): Map<Throttle, string> {
  const counters = new Map<Throttle, string>()
  const used = new Map<string, number>()
  for (const { place, entries } of places) {
    for (const entry of entries) {
      if (!isThrottle(entry) || counters.has(entry)) continue
      const parts = throttleParts(entry)
      if (parts.bucket !== undefined) {
        counters.set(entry, `bucket ${parts.bucket}`)
        continue
      }
      const name = `${place} ${definition(parts)}`
      const count = (used.get(name) ?? 0) + 1
      used.set(name, count)
      counters.set(entry, count === 1 ? name : `${name} #${count}`)
    }
  }
  return counters
}

/** The Express response, as the limit uses it (it is on the request: `request.res`). */
interface HttpResponse {
  readonly headersSent: boolean
  setHeader(name: string, value: string): unknown
}

/** Runs one Throttle value on a request: the built-in middleware behind it. @internal */
export class ThrottleRequests {
  constructor(
    private readonly throttle: Throttle,
    /** From `throttleCounters()`. */
    private readonly counter: string,
    private readonly limiter: RateLimiterManager,
  ) {}

  async handle(request: Request, next: Next): Promise<Response> {
    const parts = throttleParts(this.throttle)
    const who = await whoCounts(parts, request)
    const counts: Count[] = parts.windows.map((window) => ({
      window,
      key: `throttle:${hash(`${this.counter}|${window.seconds}|${who}`)}`,
    }))

    const reply = (request as { res?: HttpResponse }).res
    const setHeaders = (headers: Record<string, number>) => {
      if (reply === undefined || reply.headersSent) return
      for (const [name, value] of Object.entries(headers)) reply.setHeader(name, String(value))
    }
    const refuse = async (count: Count) => {
      const seconds = Math.max(1, await this.limiter.availableIn(count.key))
      setHeaders({
        'X-RateLimit-Limit': count.window.max,
        'X-RateLimit-Remaining': 0,
        'X-RateLimit-Reset': Math.floor(currentTime() / 1000) + seconds,
      })
      return new TooManyRequestsException(undefined, seconds)
    }

    // A quick look first: a request over the limit is turned away without writing anything.
    for (const count of counts) {
      if (await this.limiter.tooManyAttempts(count.key, count.window.max)) throw await refuse(count)
    }
    // Then count each window (`hit` is atomic). If one goes over, take back what this request
    // counted, so a request turned away counts nowhere, also when many come at once.
    const remaining = new Map<Count, number>()
    const undo: (() => Promise<void>)[] = []
    for (const count of counts) {
      const counted = await this.limiter.countAttempt(count.key, count.window.seconds)
      undo.push(counted.undo)
      if (counted.hits > count.window.max) {
        await Promise.all(undo.map((takeBack) => takeBack()))
        throw await refuse(count)
      }
      remaining.set(count, count.window.max - counted.hits)
    }

    // The headers show the window with the fewest requests left, across every limit on the
    // route (the ones that ran before this one too).
    let tightest = counts[0] as Count
    for (const count of counts) {
      if ((remaining.get(count) ?? 0) < (remaining.get(tightest) ?? 0)) tightest = count
    }
    const mine = { limit: tightest.window.max, remaining: remaining.get(tightest) ?? 0 }
    const before = shown.get(request)
    if (before === undefined || mine.remaining < before.remaining) {
      shown.set(request, mine)
      setHeaders({ 'X-RateLimit-Limit': mine.limit, 'X-RateLimit-Remaining': mine.remaining })
    }
    return next()
  }
}

/** The numbers each request's headers show so far, for routes with more than one limit. */
const shown = new WeakMap<object, { readonly limit: number; readonly remaining: number }>()

/** Who the count is for: `.by()`'s key, everyone, the logged-in user, else the client's IP. */
async function whoCounts(parts: Parts, request: Request) {
  if (parts.global) return 'everyone'
  if (parts.by !== undefined) return `by:${String(await parts.by(request))}`
  const user = (request as { user?: { id?: unknown } | null }).user
  if (user !== undefined && user !== null && user.id !== undefined && user.id !== null) {
    return `user:${String(user.id)}`
  }
  return `ip:${request.ip ?? 'unknown'}`
}

function hash(text: string) {
  return createHash('sha1').update(text).digest('hex')
}
