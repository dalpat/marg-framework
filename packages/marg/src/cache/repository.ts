import { createFacade } from '../core/facade.js'
import type { DatabaseManager } from '../db/manager.js'
import { DatabaseStore } from './database-store.js'
import { type Lifetime, lifetimeSeconds } from './lifetime.js'
import { Lock } from './lock.js'
import { MemoryStore } from './memory-store.js'
import type { RedisSettings } from './redis-store.js'
import { type Cached, decode, encode } from './serialize.js'
import type { CacheStore } from './store.js'

/** The stores Marg has. `CACHE_STORE` picks the one `Cache` uses. */
export type CacheStoreName = 'database' | 'memory' | 'redis'

export const cacheStoreNames: readonly CacheStoreName[] = ['database', 'memory', 'redis']

/**
 * One cache store with Laravel's cache API. `Cache` is the default store's; `Cache.store('redis')`
 * gives another's. Values go in and out as JSON (see `Cached`).
 */
export class Repository {
  private ready: Promise<CacheStore> | undefined

  /** @internal Use `Cache` or `Cache.store(name)`. */
  constructor(store: CacheStore | (() => Promise<CacheStore>)) {
    if (typeof store !== 'function') this.ready = Promise.resolve(store)
    else this.opener = store
  }

  private opener: (() => Promise<CacheStore>) | undefined

  /** The store, connected on first use. @internal */
  storeReady(): Promise<CacheStore> {
    if (this.ready === undefined) {
      const connecting = (this.opener as () => Promise<CacheStore>)()
      this.ready = connecting
      // A failed connection is tried again on the next use.
      connecting.catch(() => {
        if (this.ready === connecting) this.ready = undefined
      })
    }
    return this.ready
  }

  /**
   * The value, or `null` when it is missing or expired (or `defaultValue` when given).
   *
   * ```ts
   * const user = await Cache.get<User>('user:1')   // User fields | null
   * const views = await Cache.get('views', 0)       // number
   * ```
   */
  async get<Value = unknown>(key: string): Promise<Cached<Value> | null>
  async get<Value>(key: string, defaultValue: Value): Promise<Cached<Value>>
  async get(key: string, defaultValue: unknown = null): Promise<unknown> {
    const text = await (await this.storeReady()).get(key)
    const value = text === undefined ? null : decode(text)
    return value ?? defaultValue
  }

  /** Several values at once: `{ key: value or null }`. */
  async many<Value = unknown>(
    keys: readonly string[],
  ): Promise<Record<string, Cached<Value> | null>> {
    const texts = await (await this.storeReady()).many(keys)
    const values: Record<string, unknown> = {}
    keys.forEach((key, index) => {
      const text = texts[index]
      values[key] = text === undefined ? null : decode(text)
    })
    return values as Record<string, Cached<Value> | null>
  }

  /** True when the key is there (and its value is not `null`). */
  async has(key: string): Promise<boolean> {
    return (await this.get(key)) !== null
  }

  /** True when the key is not there. */
  async missing(key: string): Promise<boolean> {
    return !(await this.has(key))
  }

  /**
   * Stores a value for `lifetime` (`'10 minutes'`, `'1 hour'`, seconds or a `Date`); without
   * one, forever. A lifetime of 0 or less removes the key.
   */
  async put(key: string, value: unknown, lifetime?: Lifetime): Promise<void> {
    const store = await this.storeReady()
    const seconds = lifetime === undefined ? undefined : lifetimeSeconds(lifetime)
    if (seconds !== undefined && seconds <= 0) {
      await store.forget(key)
      return
    }
    await store.put(key, encode(value), seconds)
  }

  /** Stores several values with one lifetime (without one, forever). */
  async putMany(values: Readonly<Record<string, unknown>>, lifetime?: Lifetime): Promise<void> {
    const store = await this.storeReady()
    const seconds = lifetime === undefined ? undefined : lifetimeSeconds(lifetime)
    const keys = Object.keys(values)
    if (seconds !== undefined && seconds <= 0) {
      for (const key of keys) await store.forget(key)
      return
    }
    await store.putMany(
      keys.map((key) => [key, encode(values[key])] as const),
      seconds,
    )
  }

  /**
   * Stores the value only when the key is missing, in one atomic step: of many requests at the
   * same time, exactly one gets `true`.
   */
  async add(key: string, value: unknown, lifetime?: Lifetime): Promise<boolean> {
    const seconds = lifetime === undefined ? undefined : lifetimeSeconds(lifetime)
    if (seconds !== undefined && seconds <= 0) return false
    return (await this.storeReady()).add(key, encode(value), seconds)
  }

  /** Stores a value with no expiry. */
  forever(key: string, value: unknown): Promise<void> {
    return this.put(key, value)
  }

  /**
   * The cached value; when it is missing, runs `make`, stores what it gives for `lifetime`, and
   * gives that. Both times you get the value as the cache gives it back (its JSON), so a hit and
   * a miss look the same.
   *
   * ```ts
   * const posts = await Cache.remember('posts', '10 minutes', () => Post.all())
   * ```
   */
  async remember<Value>(
    key: string,
    lifetime: Lifetime,
    make: () => Value | Promise<Value>,
  ): Promise<Cached<Awaited<Value>>> {
    return this.rememberFor(key, lifetime, make)
  }

  /** Like `remember`, with no expiry. */
  async rememberForever<Value>(
    key: string,
    make: () => Value | Promise<Value>,
  ): Promise<Cached<Awaited<Value>>> {
    return this.rememberFor(key, undefined, make)
  }

  private async rememberFor<Value>(
    key: string,
    lifetime: Lifetime | undefined,
    make: () => Value | Promise<Value>,
  ): Promise<Cached<Awaited<Value>>> {
    const store = await this.storeReady()
    const cached = await store.get(key)
    if (cached !== undefined) {
      const value = decode(cached)
      if (value !== null) return value as Cached<Awaited<Value>>
    }
    const text = encode(await make())
    const seconds = lifetime === undefined ? undefined : lifetimeSeconds(lifetime)
    if (seconds === undefined || seconds > 0) await store.put(key, text, seconds)
    return decode(text) as Cached<Awaited<Value>>
  }

  /** The value (or `defaultValue`), and removes the key. */
  async pull<Value = unknown>(key: string): Promise<Cached<Value> | null>
  async pull<Value>(key: string, defaultValue: Value): Promise<Cached<Value>>
  async pull(key: string, defaultValue: unknown = null): Promise<unknown> {
    const value = await this.get(key, defaultValue)
    await this.forget(key)
    return value
  }

  /** Removes the key. True when it was there. */
  async forget(key: string): Promise<boolean> {
    return (await this.storeReady()).forget(key)
  }

  /** Removes every key of this store (and its locks). */
  async flush(): Promise<void> {
    await (await this.storeReady()).flush()
  }

  /**
   * Adds `by` (1) to a whole number and gives the new number, in one atomic step. A missing key
   * starts at 0 (and has no expiry); an existing key keeps its lifetime.
   */
  async increment(key: string, by = 1): Promise<number> {
    if (!Number.isSafeInteger(by)) throw new TypeError(`increment needs a whole number, got ${by}.`)
    return (await this.storeReady()).increment(key, by)
  }

  /** Takes `by` (1) from a whole number and gives the new number, in one atomic step. */
  decrement(key: string, by = 1): Promise<number> {
    return this.increment(key, -by)
  }

  /**
   * An atomic lock that frees itself after `lifetime` (`'10 seconds'`).
   *
   * ```ts
   * await Cache.lock('reports', '10 seconds').run(async () => { … })
   * ```
   */
  lock(name: string, lifetime: Lifetime): Lock {
    return new Lock(() => this.storeReady(), name, lifetime)
  }

  /** The lock `name` as held by `owner` (from `lock.owner`), for example in another process. */
  restoreLock(name: string, owner: string, lifetime: Lifetime = 1): Lock {
    return new Lock(() => this.storeReady(), name, lifetime, owner)
  }

  /** Deletes expired items and locks (database store). Gives how many. */
  async prune(): Promise<number> {
    return (await this.storeReady()).prune()
  }
}

/** `Config.cache`, as Marg reads it. */
export interface CacheSettings {
  /** `CACHE_STORE`: the store `Cache` uses. */
  readonly default: string
  /** `CACHE_LIMITER`: the store `RateLimiter` counts in (default: the default store). */
  readonly limiter?: string | undefined
  /** `CACHE_PREFIX`: the start of every Redis key. */
  readonly prefix?: string | undefined
  readonly redis?: RedisSettings | undefined
}

/**
 * The app's cache: the default store (`CACHE_STORE`), and the others through `store(name)`. Use
 * it through the `Cache` facade.
 */
export class CacheManager extends Repository {
  private readonly stores = new Map<CacheStoreName, Repository>()
  private readonly opened: Promise<CacheStore>[] = []

  /** @internal `startApp` makes it. */
  constructor(
    readonly settings: CacheSettings,
    private readonly database: DatabaseManager | undefined,
    private readonly appFolder: string,
  ) {
    super(() => this.store(storeName(settings.default)).storeReady())
  }

  /**
   * Another store than the default one: `Cache.store('redis').put(…)`.
   */
  store(name?: CacheStoreName): Repository {
    const wanted = name ?? storeName(this.settings.default)
    let repository = this.stores.get(wanted)
    if (repository === undefined) {
      repository = new Repository(() => {
        const opening = this.open(wanted)
        this.opened.push(opening)
        return opening
      })
      this.stores.set(wanted, repository)
    }
    return repository
  }

  /** Connects the stores the app uses now, so a wrong `.env` stops start-up. @internal */
  async connect(names: readonly string[]): Promise<void> {
    for (const name of new Set(names)) {
      if (name === 'redis') await this.store('redis').storeReady()
    }
  }

  /** Closes the stores' connections. Marg does this when the app stops. @internal */
  async close(): Promise<void> {
    const stores = await Promise.allSettled(this.opened)
    for (const store of stores) if (store.status === 'fulfilled') await store.value.close()
  }

  /** @internal Nest calls this when the app stops. */
  async onApplicationShutdown() {
    await this.close()
  }

  private async open(name: CacheStoreName): Promise<CacheStore> {
    switch (name) {
      case 'memory':
        return new MemoryStore()
      case 'database':
        if (this.database === undefined) {
          throw new Error(
            "The cache store 'database' needs the app's database (config/database.ts).",
          )
        }
        return new DatabaseStore(this.database)
      case 'redis': {
        const { RedisStore } = await import('./redis-store.js')
        return RedisStore.connect(
          this.settings.redis ?? {},
          this.settings.prefix ?? '',
          this.appFolder,
        )
      }
    }
  }
}

function storeName(name: string): CacheStoreName {
  if (!cacheStoreNames.includes(name as CacheStoreName)) {
    throw new Error(`There is no cache store '${name}'. Use one of: ${cacheStoreNames.join(', ')}.`)
  }
  return name as CacheStoreName
}

/**
 * The cache, like Laravel's `Cache` facade. The store comes from `CACHE_STORE` in `.env`:
 * `database` (the `cache` table), `memory` (this process only; tests) or `redis`.
 *
 * ```ts
 * import { Cache } from 'marg/cache'
 *
 * const posts = await Cache.remember('posts', '10 minutes', () => Post.all())
 * await Cache.put('key', 'value', '1 hour')
 * await Cache.lock('reports', '10 seconds').run(async () => { … })
 * ```
 */
export const Cache: CacheManager = createFacade<CacheManager>('Cache', CacheManager)
