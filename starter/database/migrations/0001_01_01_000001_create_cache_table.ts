import { migration } from 'marg/db'

// The `cache` table. The rate limiter counts here (`CACHE_LIMITER=database`), for example the
// login attempts.
export default migration({
  up: (schema) =>
    schema.create('cache', (table) => {
      table.string('key').primary()
      table.text('value')
      table.integer('expiration').index()
    }),

  down: (schema) => schema.dropIfExists('cache'),
})
