# marg

## 0.3.0

### Minor Changes

- 44927f1: Upgrading from 0.2: see docs/guide/upgrading.md.
  - **One JSON shape for every error (breaking):** `{ "message": "…" }`, plus `errors` on a 422.
    Nest's `error` and `statusCode` keys are gone, so a 403 is now
    `{ "message": "This action is unauthorized." }` and `findOrFail(999)`'s 404
    `{ "message": "No Post found with id 999." }`:
    **Nest's `error` and `statusCode` keys are gone from 403 and 404 answers** (and the others).
    Nest's own exceptions get it too (`throw new BadRequestException('Bad title')` →
    `{ "message": "Bad title" }`); other keys a Nest exception carries stay. **Nest's
    `ValidationPipe` answer changes:** `message` was a list, it is now a string (the first message,
    "(and 1 more error)"), and the list moves to `messages`. A bad JSON body says "The request body
    is not valid JSON." and a body too large "The request body is too large.". An unknown route is
    404 `{ "message": "Not Found" }` (was "Cannot GET /x"). A 500 from an error that is not an HTTP
    error is `{ "message": "Server Error" }` (was "Internal server error").
  - **`createApp({ errors: { report, render, dontReport } })`:** `[ErrorClass, fn]` entries, typed,
    matched with `instanceof`. Report hooks run as well as the log line; a render hook returns
    `response(body, status)` or `undefined`; `dontReport` skips both. HTTP errors below 500 are not
    reported. Hooks and an error's own `report()` get a context: the request id, method and path.
    Every error is reported once, before any filter answers it (also your own filters). An error a
    command throws runs the report hooks and writes a log line.
  - **`HttpError` (marg/http):** an app's error with an HTTP status, like Laravel's
    `HttpException`: `class OutOfStock extends HttpError { override status = 409 }`, or
    `new HttpError(message, { status, headers })`. Its message shows for every status and its
    headers (`Retry-After`) reach the answer. **A `status` field on a plain error does not set the
    HTTP status (it never did: 0.2 answered 500 too): extend `HttpError`.** Errors from HTTP clients and SDKs (axios, the OpenAI
    SDK) answer 500 "Server Error" and are reported. Any error class may have `render(request)` and
    `report(context)` methods.
  - **`APP_DEBUG=true` now does something:** 500 answers add `exception`, `file`, `line` and
    `trace`. **Set `APP_DEBUG=false` on every server** (the 0.2 starter's `.env.example` had it
    on). Start-up and `marg build` warn when it is on and `APP_ENV` is not `local` or `testing`.
  - **Web routes answer a browser with a simple HTML error page** (escaped); `/api` always answers
    JSON, and so do web routes when the client asks for JSON.
  - Your own Nest exception filters (`@UseFilters()`, `APP_FILTER`) still win over Marg's answer.
    `MargExceptionFilter` (from `marg/core`) is the base filter to extend instead of Nest's
    `BaseExceptionFilter`, to keep Marg's answer after your own code.
  - A Nest start-up error about a constructor type that is gone ("argument Function at index
    [0]") now names the class and the fix (`import type` erases it). The starter's Biome settings
    no longer turn such imports into `import type` (`useImportType` is off), and the starter has
    `@types/express`.
  - `marg dev` answers `/api` with 503 `{ "message": "The app is restarting." }` while the app
    restarts (it was a text 502).
  - **Testing:** `app.fakeErrors()`, `app.assertReported(ErrorClass | check)`,
    `app.assertNotReported(ErrorClass | check)`, `app.assertNothingReported()`. A failed check on a
    500 still shows the error with `fakeErrors()`.

### Patch Changes

- ec06d66: Upgrading from 0.2: see docs/guide/upgrading.md.
  - **Resource routes:** `Route.apiResource('/posts', PostController)` gives index, store, show,
    update and destroy; `Route.resource()` adds create and edit. Only the methods the controller has
    get a route; a controller with none of them (or a typo like `destory()`) stops start-up.
    Laravel's paths and names (`posts.index` …), `.only([…])`, `.except([…])` (typed),
    `.middleware(…)`, groups, nested resources (`'/posts.comments'`), `.shallow()` and
    `.parameters({ posts: 'article' })`.
  - **PATCH now reaches `update`:** one controller method may take PUT and PATCH on the same path
    (other pairs are still an error).
  - **Named routes:** `.name('user')`, `Route.group({ name: 'admin.' })`, and
    `route('posts.show', { post: 1 })` from `marg/http`. The URL takes the request's scheme and host
    only when the host is trusted (`APP_URL`'s host and subdomains, `STATEFUL_DOMAINS`, the new
    `TRUSTED_HOSTS`), else `APP_URL`; in a test, the app under test's URL. `{ absolute: false }`
    gives the path; extra parameters become the query string; objects are refused. The starter's
    auth routes are named (`login`, `register`, `logout`, `user`, `tokens.*`).
  - **Typed names:** a wrong name or a missing parameter is a TypeScript error. The names come from
    the new `routes/types.ts` (commit it): `marg serve` and `marg dev` keep it up to date,
    `marg route:types` writes it, and `marg route:types --check`, `pnpm check` and `marg build` fail
    when it is out of date. Apps made before this have no file and keep working; run
    `marg route:types` once you name a route.
  - **Routing is now by specificity:** the most specific route wins, whatever the order (a fixed
    segment beats a parameter, a parameter beats a wildcard), across all controllers and both route
    files. Before, the first route registered won. **Two equally specific routes that match the same
    URL now stop start-up**, naming both.
  - **New start-up checks:** a `@Param('x')` that a route path does not have; an optional parameter
    written `:year?` (write `{/:year}`); a controller method whose parameters Marg can't read and
    that no Nest decorator fills (it was only a warning).
  - **Fixes:** two controllers that inherit a method from one base class now each get their own
    routes (before, they shared the last one's); an inherited method with a request class now runs
    its `authorize()` and validation (before, it got `undefined`); `/posts/create` reaches `create()`
    whatever the order of the class's methods.
  - `marg route:list` has a Name column (`name` in `--json`), shows `PUT|PATCH` for a resource's
    update, and lists `/posts/create` before `/posts/:post`.
  - `marg make:controller X --resource` writes all seven methods. `make:controller --api` and
    `make:model --all` now print one `Route.apiResource(...)` line instead of five routes. A
    generated `destroy()` returns nothing (the answer is 204).
  - `page.map(fn)` on a paginator changes the items and keeps the page links and URLs.
- 2d9cf8b: Upgrading from 0.2: see docs/guide/upgrading.md.
  - **Route model binding:** a controller parameter typed with a model and named like a route
    parameter gets the model: `show(post: Post)` on `/posts/:post`. No row, or a value no row can
    have (`/posts/abc`, `/posts/1.5`, a number too big): 404 `No Post found.`, with no query (so
    PostgreSQL never answers 500). Each model loads once per request, right after the route's
    `auth`, `guest` and Throttle middleware, so a guest gets 401 before any lookup.
  - **Another column:** `static override routeKey = 'slug'` on the model, or `.bindBy({ post: 'slug' })`
    on a route or resource (typed from `routes/types.ts`).
  - **Nested routes are always checked:** on `/posts/:post/comments/:comment` the comment must
    belong to the post, else 404, also when the method takes only the comment (the post is loaded
    through `Comment.post()`, and readable with `this.route('post')`). Each model is checked against
    the path parameter right before it, all the way up. No relation stops start-up;
    `.withoutScopedBindings()` turns the check off.
  - **`this.route('post')`** in request classes and **`routeModel(request, 'post')`** (from
    `marg/http`) in middleware give the bound model, typed.
  - **`route('posts.show', { post })`** takes a model of the class the route binds and uses its
    route key (or the route's `.bindBy()` column); `route('posts.show', post)` too, for a route
    with one parameter. Other objects are still refused.
  - A model-typed parameter with no route parameter of its name (`show(item: Post)` on
    `/posts/:post`) stops start-up and `marg build`, naming the route and the parameters it has.
  - `routes/types.ts` also lists the models route parameters bind (`marg serve` and
    `marg route:types` write them).
  - Generators: `make:model --all`, `-c --api` and `make:controller --model` write
    `show(post: Post)`, and requests with `this.inspect(…)`, so update and delete give the policy's
    own message. The make output ends with "Then run `marg route:types`".
  - **`table.uuid('uuid')`:** `uuid` on PostgreSQL, `char(36)` on MySQL, text on SQLite; a string
    in `database/types.ts`. A schema method that does not exist names the migration file.
  - Laravel's `{name}` in a route path stops the route file ("write :name, not {name}").
  - `marg route:list` shows bound parameters (`:post(slug)`) and `not scoped`; `--json` has
    `bindings` and `scopedBindings`.
  - `marg build` runs Marg's own route, parameter and binding checks first, before the
    `routes/types.ts` check and the TypeScript compiler. `marg route:types` reports a binding
    mistake instead of leaving the binding out.
  - `marg serve` restarts the app once per save, also when one save starts two compiles while
    `route:types` runs.
  - **`--parent=Post`** on `make:model` (with `--api`/`--all`) and `make:controller --model`: a nested
    controller whose `index` and `store` go through `post.comments()`, the `post_id` column, both
    relations, and the nested route line. Start-up warns when a nested resource's `index` or
    `store` does not take the parent.
  - `marg build` stops when its start-up checks can't run, instead of skipping them.

## 0.2.1

### Patch Changes

- 9b3a7af: - **Security: CSRF is now checked before the controller for every stateful request.** What was
  wrong: a request with no session cookie skipped the check, and a login was checked only inside
  `Auth.login()`, after the controller had run. So a request from a `STATEFUL_DOMAINS` host without
  the token could create a user with `POST /api/register` (then get 403), guest-only routes were
  not checked at all, and a `POST` to a `routes/web.ts` route needed no token without a cookie.
  - Now, like Laravel's web routes and Sanctum, every request that uses cookies (`routes/web.ts`, a
    Nest `@Controller()` outside `/api`, `/api` from your own site), any method except `GET`, `HEAD`
    and `OPTIONS`, needs `Sec-Fetch-Site: same-origin` or the right `X-XSRF-TOKEN` header, cookie or
    not. It is checked before route middleware (a refused request does not count toward a
    throttle), request classes and the controller. The 403 "CSRF token mismatch" answer is the same.
  - **Webhooks and other calls from servers to paths outside `/api` now get 403.** Move them to
    `routes/api.ts` (no CSRF there), or list their paths:
    `createApp({ csrf: { except: ['webhooks/*'] } })`. Such a refused call logs a warning that says
    so. Test them with `app.asApiClient()`: the default test client passes CSRF like your own page.
  - Frontend pages (`marg dev`, and the built page) now set the `XSRF-TOKEN` cookie, so the first
    `api()` `POST` works in browsers that send no `Sec-Fetch-Site` (plain HTTP on a host that is not
    localhost, Safari before 16.4). curl to a `routes/web.ts` route needs the token too.
  - **A Bearer header no longer changes CSRF or cookies.** Before, any `Authorization: Bearer …`
    header (even junk) skipped the CSRF check on `routes/web.ts` and on `/api` from your own site,
    and a login from your own page that still sent an old token got neither a cookie nor a token.
    Now, like Laravel and Sanctum, only whether the request is stateful decides: your own pages are
    CSRF-checked and get a cookie session, Bearer or not (the session counts first, then the token).
    API tools, mobile apps and other sites are not stateful: no CSRF, as before.
  - `marg route:list` has a `Kind` column (`web` or `api`, and `no CSRF` for `csrf.except` paths);
    `--json` has `kind` and `csrfExcept`.
- 3a9b9ee: - **Your own middleware.** A plain class with `handle(request, next)` in `src/http/middleware/`
  (`marg make:middleware EnsureSubscribed`), with constructor injection. Attach it by class:
  `.middleware('auth', EnsureSubscribed)`, `.middleware([EnsureRole, 'admin'])` (the parameters
  are type-checked against `handle()`). Stop with `abort(403)`, answer early with
  `response(body, status)` (also on `@Res()` and `@Redirect()` routes), or change the response
  after `await next()`. A controller may return `response(body, status)` too.
  - **Middleware for many routes** in `bootstrap/app.ts`:
    `createApp({ middleware: { global, api, web } })`. `marg route:list` shows each route's
    middleware in the order it runs.
  - `auth` and `guest` now run in the same ordered chain (they were Nest guards). Their 401 and 403
    answers are the same, and on a route with Nest guards they still run before those guards.
- fd4c833: - **Rate limits for routes:** `Throttle.perMinute(60)` from `marg/http`, attached like middleware
  (`.middleware(…)`, `Route.group()`, `createApp({ middleware: { api: [...] } })`). Also
  `perSecond`, `perHour`, `perDay`, `per(5, '10 minutes')`, `.and()`, `.by()`, `.bucket()` and
  `.global()`. Over the limit: 429 `{ "message": "Too Many Attempts." }` with `Retry-After` and
  `X-RateLimit-Reset`; every answer has `X-RateLimit-Limit` and `X-RateLimit-Remaining`. `marg route:list` shows them.
  - **CORS, on by default for `api/*`:** a new `config/cors.ts` (`CORS_ALLOWED_ORIGINS` in `.env`).
    `credentials: true` with an origin that lets every site in stops the app at start-up.
  - **Apps made before this change** now answer `api/*` with `Access-Control-Allow-Origin: *`: any
    site's page may call the API with a Bearer token, never with cookies. To narrow it, set
    `CORS_ALLOWED_ORIGINS=https://app.example.com` in `.env`, or copy `config/cors.ts` from a new
    app (`paths: []` turns it off).
  - The `memory` cache store now drops expired items as it goes. A `RateLimiter` window keeps its
    own count, so many requests at once can no longer reset it.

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
