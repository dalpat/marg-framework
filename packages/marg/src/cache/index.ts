/** marg/cache: The `Cache` facade (stores: database, memory, redis), atomic locks and the rate limiter. */

export type { DatabaseStoreOptions } from './database-store.js'
export { DatabaseStore } from './database-store.js'
export type { Lifetime, TimeUnit } from './lifetime.js'
export { Lock, LockTimeoutError } from './lock.js'
export { MemoryStore } from './memory-store.js'
export { RateLimiter, RateLimiterManager } from './rate-limiter.js'
export type { RedisSettings } from './redis-store.js'
export type { CacheSettings, CacheStoreName } from './repository.js'
export { Cache, CacheManager, Repository } from './repository.js'
export type { Cached } from './serialize.js'
export type { CacheStore } from './store.js'
