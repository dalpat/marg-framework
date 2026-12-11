import { defineConfig } from 'marg/core'

export default defineConfig((env) => ({
  name: env.string('APP_NAME', 'Marg'),
  env: env.string('APP_ENV', 'production'),
  debug: env.boolean('APP_DEBUG', false),
  port: env.integer('PORT', 3000),
  /** Where the app is. `/api` requests from this site use the session cookie (your frontend). */
  url: env.string('APP_URL', `http://localhost:${env.string('PORT', '3000')}`),
  /** Signs the session cookies. `marg new` sets it; make a new one with `marg key:generate`. */
  key: env.string('APP_KEY'),
}))
