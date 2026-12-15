---
"marg": minor
---

Security and data fixes from the 2026-12-11 review (section 1). Some change what an app sees:

- **Conditions never widen a query.** `where({ id: undefined })`, `where('id', undefined)`,
  `whereIn('id', [undefined])` and `where({})` now throw a `ModelError` instead of dropping the
  condition (`where({ id: maybeId }).delete()` used to delete every row). Use `null` for
  `IS NULL`. `find(undefined)` gives `null` without a query.
- **Plain values only.** A value in a condition or a write must be text, a number, a boolean, a
  `Date`, `null` (or a Buffer). An object or array is a `ModelError`, except for JSON columns.
  `attach()` values are checked and cast too, and may use model names (`isFeatured`). The MySQL
  pool also sets `stringifyObjects`, so even an older `mysql2` can't turn an object into
  `key = value` SQL through `DB.kysely()` (the classic login bypass; `mysql2` 3.26 already sends
  objects as text).
- **New: `APP_TIMEZONE`** (`Config.app.timezone`, default `UTC`, like Laravel). Dates are stored as
  this time zone's wall time (`2026-12-10 09:30:00`) on every database, and the database session
  uses it, so the server's time zone no longer shifts them. Before, PostgreSQL and MySQL stored
  the Node process's local time: on a server that is not on UTC, existing rows hold local times.
  MySQL needs its time zone tables for a named zone other than UTC (a clear error says so).
  `DB.kysely()` also sends a `Date` as that text, and reads dates in that time zone.
- **New: `TRUSTED_PROXIES`** (`Config.app.trustedProxies`, default none, like Laravel's
  TrustProxies). `*` trusts the proxy in front of the app; or IPs and ranges, `loopback`. Then
  `request.ip()`, the scheme and the host (page links) come from `X-Forwarded-*`. An invalid entry
  stops start-up.
- **New: `DB_SSLMODE` / `DB_SSLROOTCERT`**, and `?sslmode=` / `?sslrootcert=` in `DATABASE_URL`
  (`require`, `verify-ca`, `verify-full`; MySQL's `ssl-mode=REQUIRED` works too). Before, the
  query string was dropped and the password went without TLS. Now any other `DATABASE_URL`
  parameter, and `sslmode=prefer`/`allow`, is a config error.
- **`RateLimiter.attempt(key, max, callback, decaySeconds?)`**, like Laravel's: counts first, in
  one atomic step, then runs the callback. The starter's login uses it: 20 parallel guesses no
  longer all pass a limit of 5. Apps made before this keep the old check-then-count code in their
  `AuthController`: copy the new `login()` from the starter.
- **Login CSRF on `routes/web.ts`**: a login whose `Origin` or `Referer` is another site now needs
  the CSRF token, also in browsers without `Sec-Fetch-Site` (older Safari, plain HTTP).
- **Locks are held once.** `acquire()` is `false` while the lock is taken, also for the same
  `Lock` object or owner (database, memory and Redis stores, like Laravel's Redis lock).
  `restoreLock(name, owner).acquire()` no longer shortens the holder's lock to 1 second.
- **Logs**: text lines escape newlines and terminal codes in messages and stacks; secrets are
  hidden by any key that names `password`, `secret`, `token`, `apiKey`, `privateKey`,
  `authorization`, `cookie` or `credential` (`password_confirmation`, `secret_key`), also inside a
  `Map`, `Set` or `Headers` (a `Map` is now logged as an object, a `Set` as a list).
- **Transactions**: a failed COMMIT gives the connection back (SQLite hung, PostgreSQL leaked);
  when the rollback fails too, the work's own error comes out; `DB.transaction()`s side by side
  in one transaction (or in concurrent test requests) take turns for their savepoints; the first
  column read inside and outside a transaction at once no longer deadlocks on SQLite.
- **Models**: a change inside a JSON value (`post.meta.theme = 'dark'`) or a `Date` is saved;
  MariaDB JSON columns are read as JSON; a MySQL insert into a table with no `id` works;
  `sync([1, 1])` links once.
- **Cache**: `increment` inside a MySQL transaction sees other connections' changes (it threw
  "too many requests changed …").
- **SQLite table rebuilds** keep triggers, and refuse a table with `CHECK`, `COLLATE`, `STRICT`
  or `WITHOUT ROWID` with a clear error instead of dropping them.
- Starter: `GET`/`DELETE /api/tokens` need the session or a `*` token; `config/app.ts` has
  `timezone` and `trustedProxies`; `config/database.ts` has `sslmode` and `sslrootcert`.
