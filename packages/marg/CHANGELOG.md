# marg

## 0.2.0

### Minor Changes

- ff5cafa: Security and data fixes from the 2026-12-11 review (section 1). Some change what an app sees:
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

### Patch Changes

- 7824d3e: - **`/posts/abc` is a 404 on PostgreSQL too.** `find()` and `findOrFail()` with an id that is not a
  whole number (`Number('abc')`, `1.5`, `99999999999999999999`) answered 500 on PostgreSQL. Now they
  find nothing, without a query, on every database. This fixes the controllers `make:controller`
  writes.
  - **`User.factory()` works in app code.** A model that imports only `marg/auth` (like the starter's
    `User`) got `undefined` from `factory()` outside tests and seeders. Now every model has it.
- 9f88a79: - **Install `marg` with one line**, like Laravel:
  `curl -fsSL https://github.com/dalpat/marg-framework/releases/latest/download/install.sh | sh`
  (Windows: `irm …/install.ps1 | iex`). It installs one small `marg` file in `~/.marg/bin`, with no
  sudo. `marg new my-app` creates an app; inside an app, `marg` runs the app's own Marg version;
  `marg self-update` updates it.
  - **Until `marg` is on npm**, `marg new` takes the Marg package from the GitHub release. The app's
    `package.json` points at that file, and a one-line `.npmrc` (`allow-remote=root`) lets npm 12
    install it.
- c087c1b: - **One copy of Nest in linked apps.** In an app made by `marg new` from the Marg repo, every Nest
  exception (`NotFoundException`, `ForbiddenException`, …) answered 500. The app and Marg now share
  the app's copy of Nest. Apps you already have are fixed too, after `pnpm build` in the repo.
  - **A controller parameter that nothing fills is an error.** `store(input: PostInput)` with an
    interface, `show(id: string)` without `@Param()` or a service as a method parameter was silently
    `undefined`. Now start-up and `marg build` stop, and say what to use.
  - **`Validated<StorePostRequest>`** (from `marg/validation`): the type of a request class's checked
    data, for your services.
  - `marg start` needs a new `marg build` after this update.

## 0.1.0

The first beta. Marg is `0.x`: the API can still change between minor versions (like Laravel's
Rust and Go ports). Read the changelog before you update.

### Minor Changes

- **App and CLI:** `marg new` (`--database`, `--auth`, `--frontend`, `--git`), `marg dev`,
  `marg serve`, `marg build`, `marg start`, `marg --version`. A global `marg` hands over to the
  app's own version.
- **Routing (`marg/http`):** route files (`routes/api.ts`, `routes/web.ts`) with
  `Route.get/post/put/patch/delete/group`, type-checked `[Controller, 'method']`, `auth` and
  `guest` middleware. Plain controller classes; no Nest module to edit.
- **Injection:** constructor injection without `@Injectable()`. Clear start-up errors for what
  can't be injected. The Nest way still works.
- **Config (`marg/core`):** one file per topic in `config/`, typed `env` readers, typed
  `Config.app.name`, one list of every problem at start-up.
- **Database (`marg/db`):** SQLite, PostgreSQL, MySQL and MariaDB on Kysely. Laravel-style
  migrations with `up` and `down`, `migrate`, `migrate:rollback`, `migrate:fresh`,
  `db:types` (types from the migration files), `DB.transaction`, `DB.kysely()`.
- **Models (`marg/orm`):** `Model<'posts'>` with no field list, typed queries, relations with
  `with()` (no lazy loading), scopes, automatic casts, pagination, factories and seeders.
- **Requests (`marg/validation`):** `FormRequest` with a required `authorize()`, a typed rule
  builder, typed `validated()`, Laravel's 422 JSON.
- **Policies and auth (`marg/auth`):** policies named in the model's `extends` line, typed
  `user.can()`, `Auth` facade, database sessions, bcrypt, CSRF, Sanctum-style API tokens, login
  rate limit.
- **Stateless `/api`, the Sanctum way:** cookies and CSRF only for the app's own frontend
  (`APP_URL`, `STATEFUL_DOMAINS`). `POST /api/login` and `/api/register` give API tools and
  mobile apps `{ user, token }`; `Auth.isApiClient()`.
- **Cache and Log (`marg/cache`, `marg/log`):** `Cache` (database, memory, Redis; typed
  lifetimes; atomic locks), `RateLimiter`, `Log` (request id on every line, 5xx logged, `.env`
  settings).
- **Frontend (`marg/vite`):** React + TypeScript + Vite + Tailwind starter, `marg dev` on one
  URL with hot reload, one deploy (`public/build`).
- **Testing (`marg/testing`):** `test('…', async ({ app }) => …)`, a transaction per test,
  chainable checks, `actingAs`, database checks, time travel, `Log.fake()`, `marg test`.
- **Generators (`marg/console`):** `make:model -mfscpR --api --all`, `make:controller`,
  `make:request`, `make:policy`, `make:test`, `make:command`, `stub:publish`, `route:list`,
  your own typed commands in `src/console/`.
