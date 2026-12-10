import { defineConfig } from 'marg/core'

// The cache (`Cache` from marg/cache). Switching the store is one line in .env: CACHE_STORE.
// Also from .env: CACHE_LIMITER (where `RateLimiter` counts; default: the store below) and
// CACHE_PREFIX (the start of every Redis key; default: from APP_NAME, like `marg_cache_`).
export default defineConfig((env) => ({
  /** `database` (the cache table), `memory` (this process only; tests) or `redis`. */
  default: env.string('CACHE_STORE', 'database'),

  /** The Redis server: one REDIS_URL (it wins when set), or the REDIS_* parts. */
  redis: {
    url: env.string('REDIS_URL'),
    host: env.string('REDIS_HOST', '127.0.0.1'),
    port: env.integer('REDIS_PORT', 6379),
    username: env.string('REDIS_USERNAME'),
    password: env.string('REDIS_PASSWORD'),
    database: env.integer('REDIS_DB', 0),
  },
}))
