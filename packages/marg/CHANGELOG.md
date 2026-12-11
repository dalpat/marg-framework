# marg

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
