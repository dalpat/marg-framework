import { migration } from 'marg/db'

// The `cache` table (`Cache` with CACHE_STORE=database, and the rate limiter) and the
// `cache_locks` table (`Cache.lock()`).
export default migration({
  up: async (schema) => {
    await schema.create('cache', (table) => {
      table.string('key').primary()
      table.mediumText('value')
      table.integer('expiration').index()
    })

    await schema.create('cache_locks', (table) => {
      table.string('key').primary()
      table.string('owner')
      table.integer('expiration').index()
    })
  },

  down: async (schema) => {
    await schema.dropIfExists('cache_locks')
    await schema.dropIfExists('cache')
  },
})
