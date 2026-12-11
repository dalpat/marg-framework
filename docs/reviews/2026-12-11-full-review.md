# Full review — 2026-12-11

> Read-only review of everything built (steps 1–11, commit `92172e8`). **Nothing was fixed.**
> 5 reviewers in parallel: core/CLI runtime · database/ORM · security · cache/log/testing/CLI generators · design & developer experience.
> ✔ = checked again by hand in the code.

## Count

| Severity | Count |
| -------- | ----- |
| High     | 10    |
| Medium   | 36    |
| Low      | ~35   |

---

## 1. Fix before v1: security and data

| #   | Sev    | What                                                             | Where                                                      | What goes wrong                                                                                           |
| --- | ------ | ---------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1   | high ✔ | MySQL pool has no `stringifyObjects: true`                       | `db/connect.ts:146`                                        | `where('token', {"token":1})` becomes always-true → returns the first user (classic mysqljs login bypass) |
| 2   | high ✔ | `where({ key: undefined })` drops the key; empty group = `1 = 1` | `orm/query.ts:423`                                         | `X.where({ id: maybeId }).delete()` deletes the whole table                                               |
| 3   | high ✔ | Failed COMMIT uses raw `rollback`, connection never released     | `db/manager.ts:166`                                        | SQLite: every later query hangs; PostgreSQL: pool connections leak                                        |
| 4   | high ✔ | MariaDB `json` reported as `longtext`, no cast                   | `db/columns.ts:128`                                        | JSON reads back as a string; writes expand objects (see #1)                                               |
| 5   | medium | Shared column-cache promise across transaction boundary          | `db/manager.ts:193`                                        | SQLite: two requests right after start can deadlock forever                                               |
| 6   | medium | Login/register CSRF only blocked when `Sec-Fetch-Site` exists    | `auth/request-auth.ts:360`                                 | Login CSRF from plain HTTP / older Safari via an auto-submitted form                                      |
| 7   | medium | Login limiter: check and count are not atomic                    | `starter AuthController.ts:25`, `cache/rate-limiter.ts:24` | 200 parallel guesses pass in one window instead of 5                                                      |
| 8   | medium | No trust-proxy setting anywhere (3 reviewers)                    | `core/start-app.ts`, `core/request-context.ts`             | Behind a load balancer: one IP for everyone (lock-out), `http://` page links, `Host` header in links      |
| 9   | medium | Cache lock succeeds again for the same owner                     | `cache/*-store.ts`, `cache/lock.ts`                        | A shared `Lock` object gives no mutual exclusion; `restoreLock` shrinks the holder's lock to 1 s          |
| 10  | medium | Text logs don't escape newlines / ANSI                           | `log/logger.ts:279`                                        | Fake log lines injected via user input (`email` with `\n`)                                                |
| 11  | medium | Secret hiding only by key suffix; Map/Set not hidden             | `log/logger.ts:38`                                         | `password_confirmation`, `secret_key`, `privateKey`, a headers `Map` leak                                 |
| 12  | medium | Times: UTC on SQLite, local time on PostgreSQL/MySQL             | `orm/table-info.ts:119`, `db/connect.ts`                   | Moving server time zone shifts all timestamps; dates stored a day off                                     |
| 13  | medium | `DATABASE_URL` query params dropped; no SSL option               | `db/settings.ts:178`                                       | `?sslmode=require` ignored → password sent without TLS                                                    |
| 14  | medium | MySQL `increment` retry loop inside a transaction                | `cache/database-store.ts:114`                              | REPEATABLE READ snapshot → "too many requests changed…"                                                   |
| 15  | medium | Parallel savepoints in one transaction get mixed up              | `db/manager.ts:254`                                        | `Promise.all([DB.transaction(a), DB.transaction(b)])` breaks; also concurrent test requests               |
| 16  | medium | Dirty tracking is shallow                                        | `orm/model-state.ts:36`                                    | `post.meta.theme = 'dark'; save()` saves nothing                                                          |
| 17  | medium | SQLite rebuild loses CHECK, COLLATE, triggers                    | `db/sqlite-table.ts:313`                                   | Silent loss of constraints (DESIGN says nothing is lost)                                                  |

Low (security/data): `/tokens` routes ignore token abilities, tokens never expire · no IP-only throttle; register not throttled · emails not normalized (case) · bcrypt 72-byte cut-off · cookie without `__Host-` prefix · starter `.env` deploys with `secure: false` · query string merged into POST input (passwords in logs) · remember token not rotated on password change · `attach()` values skip casts/camelCase · `sync([1,1])` duplicates · MySQL insert read-back assumes `id` · `foreign_key_check` checks the whole DB · rollback error hides the real error.

## 2. Fix before v1: runtime and generators

| #   | Sev     | What                                                       | Where                                | What goes wrong                                                         |
| --- | ------- | ---------------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------- |
| 18  | medium  | Inherited controller methods share one route               | `core/nest-routes.ts:80`             | Two controllers inheriting `index` → both get `/users`, `/posts` is 404 |
| 19  | medium  | Restart waits forever for open requests                    | `cli/serve.ts:169`, `cli/dev.ts:209` | An open SSE/long request blocks all restarts                            |
| 20  | medium  | Command `inject` treats package classes like app classes   | `core/injection.ts:109`              | `inject: { config: ConfigService }` gets a second empty ConfigService   |
| 21  | medium  | `marg dev` doesn't forward WebSocket upgrades              | `cli/dev.ts:44`                      | Nest WebSocket gateways hang in dev only                                |
| 22  | medium  | Package classes may load from Marg's copy or the CJS build | `core/injection.ts:318`              | Class identity differs → wrong or missing injection                     |
| 23  | medium  | `make:controller X --model=Post` mixes names               | `cli/make.ts:172`                    | Every generated PUT route → 500                                         |
| 24  | medium  | `make:policy UserPolicy --model=User`                      | `cli/stubs.ts:171`                   | `view(_user: User, _user: User)` → type error                           |
| 25  | medium  | Facades use a global app stack                             | `core/facade.ts:59`                  | `test.concurrent` tests share each other's DB, clock, `Log.fake()`      |
| 26  | low-med | SIGTERM in `marg start` skips Marg's own shutdown          | `cli/start.ts:18`                    | Daily log lines lost on deploy restart                                  |

Low (runtime): guest policy methods not inherited · app folder = nearest package.json (breaks if `dist/package.json` exists) · misleading "run marg build" error · production silently falls back to the parser; `marg build` doesn't fail on injection problems · `marg list`/`route:list` compile the whole app each time; temp folders left on Ctrl+C · compiler crash exits 0 · some user errors print stack traces · Vite plugin overrides user config · 5xx thrown in guards not logged · daily log buffer unbounded · env captured per test file · `-5` parsed as an option · Redis default prefix shared between apps.

## 3. Developer experience and design

| #   | Sev    | What                                                                                                                                        | Where                                 |
| --- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| 27  | high   | `starter/AGENTS.md`: broken code fences (lines 53–97)                                                                                       | `starter/AGENTS.md`                   |
| 28  | high   | `starter/AGENTS.md` is 810 lines, loaded on every agent turn                                                                                | `starter/AGENTS.md`                   |
| 29  | high   | After `marg migrate` (without `marg dev`), stale types give confusing errors and no hint                                                    | `cli/database.ts`                     |
| 30  | high   | Routes pasted by hand; no `Route.apiResource`                                                                                               | `http/route.ts`                       |
| 31  | high   | No custom route middleware (only `auth`, `guest`), no `throttle`, no CORS                                                                   | `http/route.ts`                       |
| 32  | high   | DESIGN §14 promises `.agents/skills/` and docs shipped in the package — not built                                                           | `starter/`, `package.json`            |
| 33  | medium | Three "registration" spots: `config/index.ts` line, factory `declare module` block, `AuthTypes` block                                       | starter                               |
| 34  | medium | No route model binding: `/api/posts/abc` → "No Post found with id NaN"                                                                      | `cli/stubs.ts:82`                     |
| 35  | medium | Update request + controller each run `findOrFail` (two lookups)                                                                             | `cli/stubs.ts:140`                    |
| 36  | medium | Error JSON shapes differ: 401/422 Laravel `{message}`, 403/404 Nest `{message,error,statusCode}`                                            | `auth/responses.ts`, `orm/errors.ts`  |
| 37  | medium | No exception handler / report hook; `APP_DEBUG` does nothing                                                                                | `core/`                               |
| 38  | medium | AGENTS.md examples use APIs that don't exist (`hasRole`, `hasPermission`)                                                                   | `starter/AGENTS.md`                   |
| 39  | medium | Docs say `marg …` but `marg` isn't on PATH; hard-coded `pnpm`                                                                               | `starter/AGENTS.md`, `cli/new-app.ts` |
| 40  | medium | AGENTS.md misses the core loop: `db:types` → `pnpm check` → `marg test`                                                                     | `starter/AGENTS.md`                   |
| 41  | medium | Import paths split oddly (`migration` from `marg/db`, `factory` from `marg/orm`, `authorize` vs `allowEveryone`)                            | `src/*/index.ts`                      |
| 42  | medium | DESIGN.md out of date in places (§7 `Cache.fake`, §9 "not yet make:model", §10 "login in step 8", §11 resource example, §17 drivers/layout) | `docs/DESIGN.md`                      |

Low (DX): generated files fail lint until filled (unused params) · `make:request` stub mentions `rule` without importing it · make:test stub tests `/api/hello`; `--all` makes no test · CLI wording differs ("Created …", "Created: …") · "Did you mean" too broad · hard-coded `version = '0.0.0'` · config values typed as plain `string` · `APP_DEBUG` unused · `--package-manager` not built · noisy local debug logs from Nest.

## Found while testing by hand

- **Insomnia gets "CSRF token mismatch" on `/api/register`.** Cause: `/api` accepts cookies from anywhere, so every cookie request needs CSRF proof. **Decided:** the Laravel Sanctum way (DESIGN §13): `/api` is stateless except for the app's own frontend; API tools use `POST /api/token`. Also make the CSRF error say what to do.

## 4. v1 gaps

- **high:** no CI, no release tooling (changesets/CHANGELOG), nothing published
- **high:** README says "Nothing is usable yet"; no quickstart; no docs site
- **medium:** `packages/marg` has no README; `package.json` lacks repository/homepage/bugs/keywords
- **medium:** API basics missing: custom middleware, throttle, CORS, route model binding, `apiResource`, exception handler, health route
- **low:** no CONTRIBUTING, SECURITY, semver policy; starter has no README

## 5. What is solid (all reviewers agree)

- **Error messages** are first-class: they name the file, class and exact fix.
- **Type safety end to end:** `validated()` types, route method names, factory fields, stale `types.ts`.
- **Security basics are right:** 240-bit signed session ids, HMAC CSRF tokens, timing-safe compares, tokens stored as SHA-256, remember cookie as HMAC, `validated()` has no prototype pollution, policies deny guests by default.
- **SQL safety:** identifiers go through Kysely; columns and operators are checked against real columns.
- **Migrations:** locks, per-migration transactions, batch rollback are correct.
- **Cache:** `add()` is atomic on every store; Redis flush is scoped to the app's prefix.
- **The full flow works first try:** `make:model --all` → green tests in ~4 s; `marg build` checks types and builds the frontend.
