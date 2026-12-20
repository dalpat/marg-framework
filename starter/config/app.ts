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
  /** Dates are stored as this time zone's wall time, the same on every database. */
  timezone: env.string('APP_TIMEZONE', 'UTC'),
  /**
   * The load balancers or proxies in front of the app, whose X-Forwarded-For/-Proto/-Host count
   * (the client's IP, https). None by default. `*`: the proxy that connects to the app.
   */
  trustedProxies: env.list('TRUSTED_PROXIES', []),
  /**
   * More hosts whose links route() may build from the request (APP_URL's host and subdomains,
   * and STATEFUL_DOMAINS, always count). Other hosts get APP_URL. `*.example.com`: subdomains.
   */
  trustedHosts: env.list('TRUSTED_HOSTS', []),
}))
