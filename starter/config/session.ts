import { defineConfig } from 'marg/core'

// The login session: a signed cookie, and a row in the `sessions` table while a user is logged in.
export default defineConfig((env) => ({
  /** Where sessions are kept: `database` (the sessions table) or `memory` (tests only). */
  driver: env.string('SESSION_DRIVER', 'database'),
  /** Minutes a session lasts with no request. */
  lifetime: env.integer('SESSION_LIFETIME', 120),
  /** End the session when the browser closes. */
  expireOnClose: env.boolean('SESSION_EXPIRE_ON_CLOSE', false),
  /** The cookie's name. */
  cookie: env.string('SESSION_COOKIE', 'marg_session'),
  /** The cookie's domain. Not set: only this host. */
  domain: env.string('SESSION_DOMAIN'),
  /** Send the cookies only over HTTPS. On by default in production. */
  secure: env.boolean(
    'SESSION_SECURE_COOKIE',
    env.string('APP_ENV', 'production') === 'production',
  ),
  /** `lax` (default), `strict` or `none`. */
  sameSite: env.string('SESSION_SAME_SITE', 'lax'),
  /**
   * `/api` uses the session cookie only for requests from your own frontend (like Laravel
   * Sanctum): `APP_URL`, and localhost on `PORT`. More sites here, like `app.example.com`.
   * Other clients (Insomnia, mobile apps) get a token from `/api/login` or `/api/register`, then send it as a Bearer token.
   */
  statefulDomains: env.list('STATEFUL_DOMAINS', []),
}))
