/**
 * The rate limiter, like Laravel's `RateLimiter`: count attempts per key (for example
 * `login:asha@example.com|127.0.0.1`), and stop after too many in a time window.
 */
import { createHash } from 'node:crypto'
import { createFacade } from '../core/facade.js'
import { DB } from '../db/manager.js'
import type { AnyKysely } from '../db/schema.js'

/** The attempts of one key: how many, and when they reset (unix seconds). */
interface Counter {
  readonly attempts: number
  readonly resetAt: number
}

/** Where the rate limiter counts. */
export interface RateLimiterStore {
  read(key: string): Promise<Counter | undefined>
  /** Adds one attempt and gives the new count. A new window lasts `decaySeconds`. */
  hit(key: string, decaySeconds: number): Promise<number>
  clear(key: string): Promise<void>
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000)
}

/** Counts in this process's memory (`CACHE_LIMITER=memory`): for tests and single processes. */
export class MemoryRateLimiterStore implements RateLimiterStore {
  private readonly counters = new Map<string, Counter>()

  async read(key: string) {
    return this.counters.get(key)
  }

  async hit(key: string, decaySeconds: number) {
    const now = nowSeconds()
    const counter = this.counters.get(key)
    const next =
      counter === undefined || counter.resetAt <= now
        ? { attempts: 1, resetAt: now + decaySeconds }
        : { attempts: counter.attempts + 1, resetAt: counter.resetAt }
    this.counters.set(key, next)
    return next.attempts
  }

  async clear(key: string) {
    this.counters.delete(key)
  }
}

/**
 * Counts in the `cache` table (`CACHE_LIMITER=database`, the default), so every process of the app
 * shares the counts. Each change only applies when the row is still as it was read, so two
 * requests at the same time never lose an attempt.
 */
export class DatabaseRateLimiterStore implements RateLimiterStore {
  constructor(private readonly table = 'cache') {}

  private db() {
    return DB.kysely() as unknown as AnyKysely
  }

  /** The row's key: `limiter:` and the key (hashed when it is too long for the column). */
  private rowKey(key: string) {
    const full = `limiter:${key}`
    return full.length <= 255 ? full : `limiter:${createHash('sha256').update(key).digest('hex')}`
  }

  private async row(rowKey: string) {
    const row = await this.db()
      .selectFrom(this.table)
      .select(['value', 'expiration'])
      .where('key', '=', rowKey)
      .executeTakeFirst()
    return row === undefined
      ? undefined
      : { value: String(row.value), expiration: Number(row.expiration) }
  }

  async read(key: string) {
    const row = await this.row(this.rowKey(key))
    return row === undefined ? undefined : { attempts: Number(row.value), resetAt: row.expiration }
  }

  async hit(key: string, decaySeconds: number) {
    const rowKey = this.rowKey(key)
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const now = nowSeconds()
      const row = await this.row(rowKey)
      if (row === undefined) {
        try {
          await this.db()
            .insertInto(this.table)
            .values({ key: rowKey, value: '1', expiration: now + decaySeconds })
            .execute()
          return 1
        } catch (error) {
          // Another request added the row first: count again.
          if ((await this.row(rowKey)) === undefined) throw error
          continue
        }
      }
      const expired = row.expiration <= now
      const attempts = expired ? 1 : Number(row.value) + 1
      const result = await this.db()
        .updateTable(this.table)
        .set({
          value: String(attempts),
          expiration: expired ? now + decaySeconds : row.expiration,
        })
        .where('key', '=', rowKey)
        .where('value', '=', row.value)
        .where('expiration', '=', row.expiration)
        .executeTakeFirst()
      if (Number(result.numUpdatedRows) === 1) return attempts
    }
    throw new Error(`RateLimiter: too many requests changed '${key}' at the same time.`)
  }

  async clear(key: string) {
    await this.db().deleteFrom(this.table).where('key', '=', this.rowKey(key)).execute()
  }
}

/** The rate limiter of a running app. Use it through the `RateLimiter` facade. */
export class RateLimiterManager {
  constructor(readonly store: RateLimiterStore) {}

  /** True when `key` has `maxAttempts` (or more) attempts in its current window. */
  async tooManyAttempts(key: string, maxAttempts: number): Promise<boolean> {
    return (await this.attempts(key)) >= maxAttempts
  }

  /** Adds an attempt. The window starts at the first attempt and lasts `decaySeconds` (60). */
  hit(key: string, decaySeconds = 60): Promise<number> {
    if (!Number.isInteger(decaySeconds) || decaySeconds < 1) {
      throw new TypeError(`decaySeconds must be a whole number of 1 or more, got ${decaySeconds}.`)
    }
    return this.store.hit(key, decaySeconds)
  }

  /** The attempts of `key` in its current window. */
  async attempts(key: string): Promise<number> {
    const counter = await this.store.read(key)
    return counter === undefined || counter.resetAt <= nowSeconds() ? 0 : counter.attempts
  }

  /** How many attempts are left: `maxAttempts` minus the attempts so far (never below 0). */
  async remaining(key: string, maxAttempts: number): Promise<number> {
    return Math.max(0, maxAttempts - (await this.attempts(key)))
  }

  /** Seconds until the attempts of `key` reset (0 when there are none). */
  async availableIn(key: string): Promise<number> {
    const counter = await this.store.read(key)
    return counter === undefined ? 0 : Math.max(0, counter.resetAt - nowSeconds())
  }

  /** Forgets the attempts of `key` (for example, after a good login). */
  clear(key: string): Promise<void> {
    return this.store.clear(key)
  }
}

/**
 * Counts attempts per key, like Laravel's `RateLimiter`. The counts live in the `cache` table
 * (`CACHE_LIMITER=database`, the default) or in memory (`CACHE_LIMITER=memory`, for tests).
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
