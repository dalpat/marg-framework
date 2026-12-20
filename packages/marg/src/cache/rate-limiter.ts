/**
 * The rate limiter, like Laravel's `RateLimiter`: count attempts per key (for example
 * `login:asha@example.com|127.0.0.1`), and stop after too many in a time window.
 */
import { currentTime } from '../core/clock.js'
import { createFacade } from '../core/facade.js'
import type { Repository } from './repository.js'

function nowSeconds() {
  return Math.floor(currentTime() / 1000)
}

/**
 * What `attempt` gives: the callback's result, `true` when it gives nothing, `false` when there
 * were too many attempts.
 */
// biome-ignore lint/suspicious/noConfusingVoidType: a callback with no result returns `void`.
export type Attempted<Result> = Exclude<Result, undefined | null | void> | boolean

/** The rate limiter of a running app. Use it through the `RateLimiter` facade. */
export class RateLimiterManager {
  /** Counts in a cache store (`CACHE_LIMITER`, default: the `CACHE_STORE`). */
  constructor(readonly cache: Repository) {}

  /** The cache key of when the window ends. */
  private timerKey(key: string) {
    return `limiter:${key}:timer`
  }

  /**
   * The count's cache key in the current window (none: `undefined`). Each window has its own
   * count, named by when the window ends, so a count never outlives its window and never needs
   * a reset (a reset races with requests that count at the same moment).
   */
  private async countKey(key: string): Promise<string | undefined> {
    const resetAt = Number(await this.cache.get(this.timerKey(key), 0))
    return resetAt > nowSeconds() ? `limiter:${key}:${resetAt}` : undefined
  }

  /**
   * Counts an attempt and runs `callback` if it is within `maxAttempts`, like Laravel's
   * `RateLimiter::attempt()`. Gives what `callback` gives (`true` when it gives nothing), or
   * `false` without running it when there were too many attempts. The attempt is counted first,
   * in one atomic step, so attempts that come at the same moment can never all pass: of 20
   * parallel logins with a limit of 5, exactly 5 run.
   *
   * ```ts
   * const allowed = await RateLimiter.attempt(`report:${user.id}`, 3, () => sendReport(user))
   * if (allowed === false) throw new TooManyRequestsException('Too many reports.')
   * ```
   */
  async attempt<Result>(
    key: string,
    maxAttempts: number,
    callback: () => Result | Promise<Result>,
    decaySeconds = 60,
  ): Promise<Attempted<Result>> {
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
      throw new TypeError(`maxAttempts must be a whole number of 1 or more, got ${maxAttempts}.`)
    }
    if ((await this.hit(key, decaySeconds)) > maxAttempts) return false
    const result = await callback()
    return (result ?? true) as Attempted<Result>
  }

  /**
   * True when `key` has `maxAttempts` (or more) attempts in its current window. Checking first
   * and counting later (`hit`) lets attempts that come at the same moment all pass the check: to
   * limit something, use `attempt()`, which counts and checks in one step.
   */
  async tooManyAttempts(key: string, maxAttempts: number): Promise<boolean> {
    return (await this.attempts(key)) >= maxAttempts
  }

  /** Adds an attempt. The window starts at the first attempt and lasts `decaySeconds` (60). */
  async hit(key: string, decaySeconds = 60): Promise<number> {
    return (await this.countAttempt(key, decaySeconds)).hits
  }

  /** @internal Adds an attempt; gives the count and a way to take it back. */
  async countAttempt(key: string, decaySeconds: number) {
    if (!Number.isInteger(decaySeconds) || decaySeconds < 1) {
      throw new TypeError(`decaySeconds must be a whole number of 1 or more, got ${decaySeconds}.`)
    }
    // `add` starts a window (atomic: one request starts it, and all share its end), then
    // `increment` counts in that window's own count (atomic, so no attempt is lost).
    const timer = this.timerKey(key)
    const ends = nowSeconds() + decaySeconds
    await this.cache.add(timer, ends, decaySeconds)
    const resetAt = Number(await this.cache.get(timer, ends))
    const count = `limiter:${key}:${resetAt}`
    // It lives a window longer than needed: it can't expire between `add` and `increment`.
    await this.cache.add(count, 0, Math.max(1, resetAt - nowSeconds()) + decaySeconds)
    const hits = await this.cache.increment(count)
    return { hits, undo: async () => void (await this.cache.decrement(count)) }
  }

  /** The attempts of `key` in its current window. */
  async attempts(key: string): Promise<number> {
    const count = await this.countKey(key)
    return count === undefined ? 0 : Number(await this.cache.get(count, 0))
  }

  /** How many attempts are left: `maxAttempts` minus the attempts so far (never below 0). */
  async remaining(key: string, maxAttempts: number): Promise<number> {
    return Math.max(0, maxAttempts - (await this.attempts(key)))
  }

  /** Seconds until the attempts of `key` reset (0 when there are none). */
  async availableIn(key: string): Promise<number> {
    const resetAt = Number(await this.cache.get(this.timerKey(key), 0))
    return Math.max(0, resetAt - nowSeconds())
  }

  /** Forgets the attempts of `key` (for example, after a good login). */
  async clear(key: string): Promise<void> {
    const count = await this.countKey(key)
    if (count !== undefined) await this.cache.forget(count)
    await this.cache.forget(this.timerKey(key))
  }
}

/**
 * Counts attempts per key, like Laravel's `RateLimiter`. The counts live in a cache store:
 * `CACHE_LIMITER` (`database`, `memory` or `redis`), else the default store (`CACHE_STORE`).
 *
 * ```ts
 * const key = `login:${email}|${request.ip()}`
 * // Counts this try and checks the limit in one step (a window of 60 seconds).
 * const allowed = await RateLimiter.attempt(key, 5, async () => {
 *   if (!(await Auth.attempt(email, password))) throw new ValidationException({ email: ['…'] })
 * })
 * if (!allowed) {
 *   const seconds = await RateLimiter.availableIn(key)
 *   throw new TooManyRequestsException(`Too many login attempts. Please try again in ${seconds} seconds.`, seconds)
 * }
 * await RateLimiter.clear(key)
 * ```
 */
export const RateLimiter: RateLimiterManager = createFacade<RateLimiterManager>(
  'RateLimiter',
  RateLimiterManager,
)
