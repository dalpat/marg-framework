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

/** The rate limiter of a running app. Use it through the `RateLimiter` facade. */
export class RateLimiterManager {
  /** Counts in a cache store (`CACHE_LIMITER`, default: the `CACHE_STORE`). */
  constructor(readonly cache: Repository) {}

  /** The cache key of the count, and of when the window ends. */
  private keys(key: string) {
    return { count: `limiter:${key}`, timer: `limiter:${key}:timer` }
  }

  /** True when `key` has `maxAttempts` (or more) attempts in its current window. */
  async tooManyAttempts(key: string, maxAttempts: number): Promise<boolean> {
    return (await this.attempts(key)) >= maxAttempts
  }

  /** Adds an attempt. The window starts at the first attempt and lasts `decaySeconds` (60). */
  async hit(key: string, decaySeconds = 60): Promise<number> {
    if (!Number.isInteger(decaySeconds) || decaySeconds < 1) {
      throw new TypeError(`decaySeconds must be a whole number of 1 or more, got ${decaySeconds}.`)
    }
    // Like Laravel: `add` starts a window (atomic, so two first hits never both start one), and
    // `increment` counts in it (atomic, so no attempt is lost).
    const keys = this.keys(key)
    await this.cache.add(keys.timer, nowSeconds() + decaySeconds, decaySeconds)
    const added = await this.cache.add(keys.count, 0, decaySeconds)
    const hits = await this.cache.increment(keys.count)
    // The count expired between `add` and `increment`, so `increment` made it with no expiry.
    if (!added && hits === 1) await this.cache.put(keys.count, 1, decaySeconds)
    return hits
  }

  /** The attempts of `key` in its current window. */
  async attempts(key: string): Promise<number> {
    return Number(await this.cache.get(this.keys(key).count, 0))
  }

  /** How many attempts are left: `maxAttempts` minus the attempts so far (never below 0). */
  async remaining(key: string, maxAttempts: number): Promise<number> {
    return Math.max(0, maxAttempts - (await this.attempts(key)))
  }

  /** Seconds until the attempts of `key` reset (0 when there are none). */
  async availableIn(key: string): Promise<number> {
    const resetAt = Number(await this.cache.get(this.keys(key).timer, 0))
    return Math.max(0, resetAt - nowSeconds())
  }

  /** Forgets the attempts of `key` (for example, after a good login). */
  async clear(key: string): Promise<void> {
    const keys = this.keys(key)
    await this.cache.forget(keys.count)
    await this.cache.forget(keys.timer)
  }
}

/**
 * Counts attempts per key, like Laravel's `RateLimiter`. The counts live in a cache store:
 * `CACHE_LIMITER` (`database`, `memory` or `redis`), else the default store (`CACHE_STORE`).
 *
 * ```ts
 * const key = `login:${email}|${request.ip()}`
 * if (await RateLimiter.tooManyAttempts(key, 5)) {
 *   const seconds = await RateLimiter.availableIn(key)
 *   throw new TooManyRequestsException(`Too many login attempts. Please try again in ${seconds} seconds.`, seconds)
 * }
 * await RateLimiter.hit(key) // a window of 60 seconds
 * await RateLimiter.clear(key)
 * ```
 */
export const RateLimiter: RateLimiterManager = createFacade<RateLimiterManager>(
  'RateLimiter',
  RateLimiterManager,
)
