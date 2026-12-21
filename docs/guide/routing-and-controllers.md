# Routing and controllers

## Route files

All routes live in route files. They read like English.

```ts
// routes/api.ts (every path gets /api in front)
import { Route } from 'marg/http'
import { PostController } from '../src/http/controllers/PostController.js'

Route.get('/posts', [PostController, 'index'])
Route.get('/posts/:post', [PostController, 'show'])

Route.group({ middleware: ['auth'] }, () => {
  Route.post('/posts', [PostController, 'store'])
  Route.put('/posts/:post', [PostController, 'update'])
  Route.delete('/posts/:post', [PostController, 'destroy'])
})
```

- Verbs: `get`, `post`, `put`, `patch`, `delete`.
- `[PostController, 'index']` is type-checked: a wrong method name is a TypeScript error.
- Groups share a prefix, a name prefix and middleware:
  `Route.group({ prefix: '/admin', name: 'admin.', middleware: ['auth'] }, …)`. Groups nest.
- One route: `Route.get('/me', [UserController, 'show']).middleware('auth')`.
- `routes/web.ts` (optional): no `/api` prefix, always uses cookie sessions.
- An optional parameter is a part in braces: `Route.get('/reports{/:year}', …)` takes `/reports`
  and `/reports/2026` (`:year?` is refused: Express 5 does not take it). `route('reports')` leaves
  the part out; `route('reports', { year: 2026 })` fills it.
- Parameters are `:name`. Laravel's `{name}` is refused ("write :name, not {name}"): in
  Express it would be plain text, matching only `/greet/name`.
- Every `@Param('x')` of a routed method must be a parameter of each of its paths, or the app
  does not start (it would be `undefined`).

### Which route wins

The most specific route wins, whatever the order you write the routes in, like Laravel Rust and
Go. From the left, the first segment where two paths differ decides: a fixed segment beats a
parameter, and a parameter beats a wildcard (`*path`).

```ts
Route.get('/posts/:post', [PostController, 'show'])
Route.get('/posts/featured', [PostController, 'featured']) // /posts/featured comes here
Route.get('/files/*path', [FileController, 'any']) // /files/a/b
Route.get('/files/:file', [FileController, 'one']) // /files/a
```

This holds across controllers and across `routes/api.ts` and `routes/web.ts`. Two routes that are
equally specific and can match the same URL (`/posts/:post` and `/posts/:slug`, same method) stop
start-up, naming both. Controllers with Nest's own `@Get()` decorators count too. Controllers of
Nest modules in `createApp({ imports })` are ordered the same way, but not checked for this.

## Resource routes

One line gives a controller its standard routes, like Laravel:

```ts
Route.apiResource('/posts', PostController) // an API: no create and edit
Route.resource('/photos', PhotoController) // all seven
```

| Method     | Path                | Method of the controller | Name            |
| ---------- | ------------------- | ------------------------ | --------------- |
| GET        | `/posts`            | `index`                  | `posts.index`   |
| GET        | `/posts/create`     | `create` (not API)       | `posts.create`  |
| POST       | `/posts`            | `store`                  | `posts.store`   |
| GET        | `/posts/:post`      | `show`                   | `posts.show`    |
| GET        | `/posts/:post/edit` | `edit` (not API)         | `posts.edit`    |
| PUT, PATCH | `/posts/:post`      | `update`                 | `posts.update`  |
| DELETE     | `/posts/:post`      | `destroy`                | `posts.destroy` |

A resource needs at least one of these methods (a typo like `destory()` is an error too).

- Only the methods the controller has get a route. Add `destroy()` later, and its route is there.
- The parameter is the singular of the path: `/posts` → `:post`, `/blog-posts` → `:blogPost`.
- `.only(['index', 'show'])` and `.except(['destroy'])` (type-checked against the controller).
- `.middleware('auth')` applies to all of its routes. Groups apply too (prefix, name, middleware).
- Nested: `Route.apiResource('/posts.comments', CommentController)` →
  `/posts/:post/comments/:comment`, named `posts.comments.index` and so on. `.shallow()` makes
  show, update and destroy `/comments/:comment` (named `comments.show`).
- Make a nested one with `marg make:model Comment --all --parent=Post` (or
  `make:controller CommentController --model=Comment --parent=Post`): `index(post: Post)` lists
  `post.comments()`, `store(post: Post, …)` creates through it, the migration gets `post_id`, and
  both models get their relation. It prints the nested route line.
- A nested resource's `index` or `store` that does not take the parent model lists or creates
  for every parent (Laravel's trap), so start-up warns, naming the method and the fix. It is
  only a warning: listing them all can be what you want.
- `.parameters({ posts: 'article' })` renames a parameter (then `show(article: Post)`).
- Two resources with one name (`/posts` in `api.ts` and in `web.ts`): put one in
  `Route.group({ name: 'api.' }, …)`.
- `marg make:controller PhotoController --resource` (or `--api`) writes the methods and prints the
  line.

## Named routes and `route()`

Name a route, then make its URL anywhere with `route()`:

```ts
// routes/api.ts
Route.get('/user', [AuthController, 'user']).name('user')

// anywhere (a controller, a command, a test)
import { route } from 'marg/http'

route('posts.show', { post: 1 }) // 'http://localhost:3000/api/posts/1'
route('posts.index', { page: 2 }) // 'http://localhost:3000/api/posts?page=2'
route('posts.show', { post: 1 }, { absolute: false }) // '/api/posts/1'
```

- URLs are absolute: the scheme and host come from the request when its host is trusted (see
  below), else from `APP_URL`; outside a request (a command), `APP_URL`; in a test, the URL of
  the app under test (so `assertJsonPath('url', route(…))` matches).
- Parameters the path does not use become the query string. Values are text, numbers or booleans
  (lists of them in the query). For a path parameter, a model works too: `route('posts.show',
  { post })` uses its route key (see [Route model binding](#route-model-binding)). `.` and `..`
  are encoded (`%2E`).
- Optional parts (`{/:year}`) are left out when the parameter is missing.
- Typed: a wrong name, or a missing or wrong parameter, is a TypeScript error. The names come
  from `routes/types.ts`, which `marg serve` and `marg dev` keep up to date (run
  `marg route:types` yourself otherwise). Commit it. `marg build` stops when it is out of date.
- At run time, an unknown name or a missing parameter is an error that says which. Two routes
  with one name stop the app at start-up.

### Trusted hosts

Any client can send any `Host` header. So `route()` uses the request's host only when it is
trusted, like Laravel's TrustHosts, but on by default:

- `APP_URL`'s host and its subdomains (any port). With a local `APP_URL` (`localhost`,
  `127.0.0.1`): every local host, any port (`marg dev`, tests on a free port).
- `STATEFUL_DOMAINS` hosts, and `TRUSTED_HOSTS` (`.env`, a comma list; `*.example.com` takes the
  subdomains).

Other hosts, and malformed ones (with `@`, `/`, `?`, spaces, a bad port), get `APP_URL`. The
request itself is still answered. A trusted proxy's `X-Forwarded-Host` goes through the same check.

See every route:

```bash
marg route:list                 # also --path=posts, --method=GET, --json
```

A `Name` column shows route names (when a route has one); a resource's update shows as
`PUT|PATCH`. Routes are listed so that, of two that can match one URL, the winner comes first
(`/posts/create` before `/posts/:post`). The `Kind` column says `web` (cookies + CSRF) or `api` (Bearer tokens; cookies + CSRF only from
your own frontend), and `no CSRF` for paths in `csrf.except`. Webhooks:
[Auth: Webhooks](auth-and-policies.md#webhooks).

## Middleware

Middleware runs before (and after) the controller: check something, stop the request, or change
the response. Two are built in, by name:

- `'auth'`: only logged-in users (a session cookie or a Bearer token). Guests get 401
  `{ "message": "Unauthenticated." }`.
- `'guest'`: only guests. Logged-in users get 403 `{ "message": "Already authenticated." }`.

Rate limits are built in too, as values: `Throttle.perMinute(60)` (see
[Rate limits](#rate-limits-throttle)).

### Write your own

A middleware is a plain class with `handle(request, next)`, in `src/http/middleware/`. Make one
with `marg make:middleware EnsureSubscribed`.

```ts
// src/services/BillingService.ts
import type { User } from '../models/User.js'

export class BillingService {
  async isSubscribed(user: User | null) {
    return user !== null // your own check here
  }
}

// src/http/middleware/EnsureSubscribed.ts
import { Auth } from 'marg/auth'
import { abort, type Next, type Request } from 'marg/http'
import type { BillingService } from '../../services/BillingService.js'

export class EnsureSubscribed {
  constructor(private billing: BillingService) {} // injection works, no @Injectable()

  async handle(_request: Request, next: Next) {
    if (!(await this.billing.isSubscribed(Auth.user()))) abort(402, 'Please subscribe.')
    const response = await next() // the next middleware, then the controller
    return response.header('X-Plan', 'pro') // code here runs after the controller
  }
}
```

- `request` is Express's request (the same object as Nest's `@Req()`): `request.header('x-tenant')`,
  `request.path`, `request.params`, `request.query`, `request.body`, `request.ip`. The user is
  `Auth.user()`.
- `await next()` runs the rest and gives a `Response`: `response.body` (what the controller
  returned), `response.status`, and `response.header(name, value)`.
- `handle()` must return the response. Forget the `return` and TypeScript says so.
- To stop, throw: `abort(403)`, `abort(402, 'Please subscribe.')` (from `marg/http`). The JSON is
  the same as elsewhere, `{ "message": "…" }`: 401 "Unauthenticated.", 403 "This action is
  unauthorized.", others the message or the status text (see [Errors](errors.md)).
- Or answer yourself, without calling `next()` (the controller does not run). This works on every
  route, also one that uses Nest's `@Res()` or `@Redirect()`:

```ts
// src/http/middleware/CheckMaintenance.ts
import { Cache } from 'marg/cache'
import { type Next, type Request, response } from 'marg/http'

export class CheckMaintenance {
  async handle(_request: Request, next: Next) {
    if (await Cache.get('maintenance')) {
      return response({ message: 'Down for maintenance.' }, 503).header('Retry-After', 60)
    }
    return next()
  }
}
```

- A controller may return `response(body, status)` too, to set the status and headers.
- When the controller throws (a 404, a 422), `await next()` throws too, and the code after it
  does not run.
- A middleware is made once (like a controller), not once per request. Keep per-request data in
  variables inside `handle()`.

### Attach it

By class, so a typo is a TypeScript error:

```ts
// src/http/controllers/ReportController.ts
export class ReportController {
  index() {
    return []
  }

  invoices() {
    return []
  }

  staff() {
    return []
  }
}

// routes/api.ts
Route.get('/reports', [ReportController, 'index']).middleware('auth', EnsureSubscribed)

Route.group({ prefix: '/billing', middleware: ['auth', EnsureSubscribed] }, () => {
  Route.get('/invoices', [ReportController, 'invoices'])
})
```

Parameters come after the class, and TypeScript checks them against `handle()`:

```ts
// src/http/middleware/EnsureEmailDomain.ts
import { Auth } from 'marg/auth'
import { abort, type Next, type Request } from 'marg/http'

export class EnsureEmailDomain {
  handle(_request: Request, next: Next, domain: string) {
    if (!Auth.user()?.email.endsWith(`@${domain}`)) abort(403)
    return next()
  }
}

// routes/api.ts
Route.get('/staff', [ReportController, 'staff']).middleware([EnsureEmailDomain, 'example.com'])
```

One controller method serves routes with the same middleware only: two routes on one method
with different middleware stop start-up. Give each its own method (they can call a shared one).

`[EnsureEmailDomain, 42]`, `[EnsureEmailDomain]` and a bare `EnsureEmailDomain` are TypeScript
errors, and the error says how to write it. With `plan: 'free' | 'pro'`, `[EnsurePlan, 'gold']` is
an error too.

### For many routes: `bootstrap/app.ts`

```ts
import { createApp } from 'marg/core'
import { CheckMaintenance } from '../src/http/middleware/CheckMaintenance.js'

export default createApp({
  middleware: {
    global: [CheckMaintenance], // every request a controller answers
    api: [], // routes/api.ts
    web: [], // routes/web.ts
  },
})
```

- `global` runs for every route: route files and Nest's own `@Controller()` classes. Unlike
  Laravel's, it does not run when no route matches (Nest's 404), or for files from `public/` and
  the frontend's page.
- `api` and `web` run for the routes of that file only.
- **Error answers skip the code after `await next()`**, in `global` middleware too: a header
  added there is missing on a 401, 403, 404, 409, 422 or 500 (Laravel's middleware sees those
  answers; Marg's doesn't). For a header on every answer, errors included, use Nest middleware
  in a module listed in `createApp({ imports })`. It runs before routing, so it also covers
  unknown routes (not a body the parser refuses):

```ts
// src/http/SecurityHeadersModule.ts
import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common'
import type { NextFunction, Request, Response } from 'express'

@Module({})
export class SecurityHeadersModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((_request: Request, response: Response, next: NextFunction) => {
        response.setHeader('X-Frame-Options', 'DENY')
        next()
      })
      .forRoutes('*')
  }
}

// bootstrap/app.ts
export default createApp({ imports: [SecurityHeadersModule] })
```

### The order

Each list in the order written: `global`, then `api` or `web`, then `Route.group()`'s (outer
first), then the route's own `.middleware(…)`. Code after `await next()` runs in the other order.
`marg route:list` shows it all, in order.

- The same middleware twice in the group and route lists (same parameters) runs once.
- A class in `global` and in a route's list runs twice, like Laravel's global and route
  middleware.

Inside, all of a route's middleware is one Nest interceptor:

1. Guards: Marg's login check first (so `Auth.user()` works), then Nest's guards
   (`@UseGuards()`, the app's `APP_GUARD`s). When a route has such guards, its `auth` or `guest`
   check also runs before them, so a guard that reads `request.user` never meets a guest.
2. Middleware, in the order above (`auth` and `guest` too). Route model binding loads the
   route's models in this list, right after its last `auth`, `guest` or Throttle (see
   [Route model binding](#route-model-binding)).
3. Nest's own interceptors (`@UseInterceptors()`).
4. Request classes: `authorize()`, then validation. So a guest gets 401 from `auth`, not 422.
5. The controller.

Nest's own middleware, guards and interceptors keep working next to it. On an `@Sse()` route,
Nest starts the stream before middleware runs: an early answer there sets the status and
headers, and its body is sent as one event.

### Rate limits: `Throttle`

A rate limit is a value from `marg/http`, attached wherever middleware goes:

```ts
// routes/api.ts
import { Route, Throttle } from 'marg/http'

Route.post('/messages', [MessageController, 'store']).middleware(Throttle.perMinute(60))
Route.post('/uploads', [UploadController, 'store']).middleware(
  Throttle.perMinute(10).and(Throttle.perDay(100)), // both must pass
)

// bootstrap/app.ts: 60 a minute across every API route
export default createApp({ middleware: { api: [Throttle.perMinute(60)] } })
```

- `Throttle.perSecond(n)`, `perMinute(n)`, `perHour(n)`, `perDay(n)`, or
  `Throttle.per(n, '5 minutes')` (a window like the cache's lifetimes, or seconds).
- `.and(otherLimit)`: more windows; all must pass.
- `.by((request) => key)`: count per your own key, like the logged-in user's team:
  `.by(() => Auth.user()?.teamId ?? 0)`. Never key on a value the client chooses (a header, the
  body): a client could pick a new key each time and never hit the limit.
- `.global()`: one counter for everyone.
- `.bucket('name')`: name the counter (see below).
- Not on by default. Add the line above to `bootstrap/app.ts` to limit every API route. The
  starter's login keeps its own limiter (`RateLimiter`, in `AuthController`).

What it answers:

- Every answer of a limited route (also a 404 or a 422) has `X-RateLimit-Limit` and
  `X-RateLimit-Remaining`. With `.and()`, or several limits on one route (the `api` list and the
  route's own), they show the window with the fewest requests left.
- Over the limit: 429 `{ "message": "Too Many Attempts." }` with `Retry-After` (seconds) and
  `X-RateLimit-Reset` (when the window ends, a Unix timestamp). A request turned away does not
  count in that limit's windows. It does count in the limits that ran before it (they come
  first: the `api` list before the route's own), like Laravel.
- Other sites' JavaScript can read these headers only if `config/cors.ts` lists them in
  `exposedHeaders` (see [CORS](#cors)).
- Each request counts for the logged-in user (`Auth.id()`), else for the client's IP. Behind a
  load balancer, set `TRUSTED_PROXIES`, or every client has the load balancer's IP.
- Counts live in the cache, through `RateLimiter` (`CACHE_LIMITER` picks the store; default:
  `CACHE_STORE`), and follow the app's clock: `app.travel('1 minute')` in a test starts a new
  window.
- The `memory` store counts per process: with several processes (or servers), each has its own
  count. Use `database` or `redis` for real limits.
- When the cache store is down, limited routes answer 500 (like Laravel).

**Counters.** One counter per value: every route that uses the same value shares it. So
`api: [Throttle.perMinute(60)]` is 60 a minute across all API routes, like Laravel's
`throttle:60,1` on a group. Two routes with their own `Throttle.perMinute(60)` have their own
counters. To share one limit, keep it in a variable:

```ts
// src/http/limits.ts
export const apiLimit = Throttle.perMinute(60)
```

The counter's name must be the same in every process and after a restart, so it comes from:

1. `.bucket('name')`: the name. Every limit with that name counts together (each window
   separately), even on routes with other limits.
2. Else the first place the value is attached, in this order: the `global`, `api` and `web`
   lists of `bootstrap/app.ts`, then each route in route-file order (`POST /api/messages`; its
   `Route.group()` lists count as the route's), plus the value's limits (`60 a minute`). If one
   place has two values with the same limits, the second gets a number.

So counts start again when you move a limit to another first route or change its numbers. Name
it with `.bucket()` when that matters.

`marg route:list` shows limits like `Throttle:60/minute`, `Throttle:10/minute+100/day` or
`Throttle:60/minute (bucket uploads)`.

### CORS

CORS is the browser's rule for which **other** sites' pages may call your API. It is on by
default for `api/*`, from `config/cors.ts`:

```ts
// config/cors.ts
export default defineConfig((env) => ({
  paths: ['api/*'], // [] turns Marg's CORS off
  origins: env.list('CORS_ALLOWED_ORIGINS', ['*']), // like https://app.example.com
  originPatterns: [], // regular expressions, like '^https://.*\\.example\\.com$'
  methods: ['*'],
  headers: ['*'],
  exposedHeaders: [], // see below: the rate limit headers
  // maxAge: 3600, // seconds a browser may keep a preflight answer
  credentials: false,
}))
```

- To allow only some sites, set `CORS_ALLOWED_ORIGINS=https://app.example.com,https://admin.example.com`
  in `.env`. A `*` inside a site matches any part of the host: `https://*.example.com`.
- An origin is a scheme and a host, with the port if it is not the default:
  `https://app.example.com`, `http://localhost:5173`.
- So another site's JavaScript can read the rate limit headers, list them:
  `exposedHeaders: ['X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset', 'Retry-After']`.
- Your own React page is on the same site, so it needs no CORS: it uses the session cookie.
- Other sites don't use cookies (`credentials: false`): they send a Bearer token. Their requests
  to `/api` are stateless anyway (see [Auth](auth-and-policies.md)).
- A frontend of yours on another host that should use the session cookie needs
  `credentials: true`, `CORS_ALLOWED_ORIGINS` and `STATEFUL_DOMAINS` together: see
  [Frontend on another host](auth-and-policies.md#frontend-on-another-host-cookies-across-hosts).
- `credentials: true` needs `origins` to list the sites. `*`, an origin like `https://*`, or a
  pattern that matches any site stops the app at start-up.
- A preflight is an `OPTIONS` request with `Origin` and `Access-Control-Request-Method`: Marg
  answers it (204). Other `OPTIONS` requests go to your routes, like a Nest `@Options()` route.
- Paths outside `paths` get no CORS headers, and no preflight answer.
- Wrong values stop the app at start-up, with every problem listed. An app made before
  `config/cors.ts` existed has no such file, and gets the defaults above.

Under the hood it is Nest's own CORS (`app.enableCors()`, the `cors` package), set per request.
It runs before routing, so preflight requests, 404s and error answers get the headers too. If
you add CORS the Nest way as well (`cors()` as Nest middleware), Marg's runs first: it answers
preflight requests on `paths` itself, and on other requests the later headers win. To use only
yours, set `paths: []`.

## Controllers

A controller is a plain class. What a method returns is sent as JSON.

```ts
// src/http/controllers/PostController.ts
import { HttpCode } from '@nestjs/common'
import { Post } from '../../models/Post.js'

export class PostController {
  index() {
    return Post.query().latest().paginate(15)
  }

  show(post: Post) {
    return post // /posts/:post: Marg found it (or answered 404)
  }

  @HttpCode(204)
  async destroy(post: Post) {
    await post.delete()
  }
}
```

- Shape a page of results with `page.map(post => ({ … }))`: the page numbers, `links` and the
  next and previous URLs stay. (`{ ...page, data }` loses them.)
- Make one: `marg make:controller PostController` (`--api` for the five REST methods,
  `--resource` for all seven, `--model=Post` for a full API controller with requests and a
  policy). `create` and `edit` give what a form needs (an API has no HTML forms to show).
- Extending `Controller` from `marg/http` is optional.
- Route parameters: a model by its type and name (below); a plain value with Nest's
  `@Param('post')`. `@Query()` and `@Body()` work too.
- Status codes: `POST` answers 201, the rest 200. Change it with Nest's `@HttpCode(204)`.
- Errors: throw Nest's exceptions (`NotFoundException`, `ForbiddenException`, …).
  `TooManyRequestsException` (429) is in `marg/http`.

## Route model binding

A parameter typed with a model, and named like a route parameter, gets that model, like
Laravel's implicit binding:

```ts
// routes/api.ts
Route.apiResource('/posts', PostController)
Route.apiResource('/posts.comments', CommentController) // /posts/:post/comments/:comment

// src/http/controllers/PostController.ts
show(post: Post) {
  return post // GET /api/posts/5: the post with id 5
}
update(post: Post, request: UpdatePostRequest) {
  return post.update(request.validated())
}
```

- **No row, or a value no row can have** (`/posts/abc`, `/posts/1.5`, a number too big): 404
  `{ "message": "No Post found." }`, the same as `findOrFail()` (without the value). A value that
  can't match runs no query, so PostgreSQL never fails on it.
- **Another column:** for the whole model, `static override routeKey = 'slug'` on the model (see
  [Models](models-and-migrations.md#models)). For one route or resource,
  `.bindBy({ post: 'slug' })`. Integer, decimal, UUID (`table.uuid()`) and text columns work.
- **Case:** PostgreSQL and SQLite compare text exactly. MySQL's default collation ignores case and
  accents, so `/posts/HELLO` finds `hello` there, like Laravel on MySQL. A UUID matches in any
  case on PostgreSQL (its `uuid` type) and MySQL.
- **Nested routes are always checked:** on `/posts/:post/comments/:comment`, the comment must
  belong to the post, else 404, also when the method takes only the comment
  (`show(comment: Comment)`, as the generators write it) or reads `:post` with `@Param()`. Each
  bound model is checked against the path parameter right before it, all the way up
  (`/users/:user/posts/:post/comments/:comment`: comment in post, post in user). Marg loads that
  parent too (a missing or impossible one is a 404) and finds the link through the parent's
  `comments()` relation (Laravel's way), else the child's `post()` belongsTo. A parent the method
  does not take is found through the child's belongsTo named after it (`comment.post()`). No
  relation: the app does not start, and says to add one or to turn the check off with
  `.withoutScopedBindings()` on the route or resource.
- **Shallow routes** (`/comments/:comment`) have no parent in the URL: nothing to check.
- **The name must match:** `show(item: Post)` on `/posts/:post` stops start-up (and
  `marg build`) with the route and the parameters it has. Rename one of them (for a resource:
  `.parameters({ posts: 'item' })`).
- **What is bound:** a parameter is bound when the method takes its model, or when a model after
  it on the same route does (its parent, above), like Laravel. Nothing else: on
  `POST /posts/:post/comments` with `store(request: StoreCommentRequest)`, `:post` is plain text
  (`this.param('post')`), and `this.route('post')` or `routeModel(request, 'post')` there is an
  error that says so. Take `post: Post` to bind it.
- **When:** right after the route's `auth`, `guest` and Throttle middleware (first, when it has
  none). So a guest gets 401 and a limited client 429 before any lookup, and request classes
  (`this.route('post')` in `authorize()` and `rules()`) see the model. Middleware listed after
  those can read every bound model, parents too, with `routeModel(request, 'post')` from
  `marg/http`; before, it is an error that says so.
- **Once:** each model is loaded once per request; the controller, its request class and the
  middleware share it.
- `route('posts.show', { post })` puts the model's route key in the URL (the route's `.bindBy()`
  column if it has one); for a route with one parameter, `route('posts.show', post)` works too.
  A model of another class is a TypeScript error.
- The models and their names are typed from `routes/types.ts` (`this.route('post')`,
  `routeModel()`, `.bindBy()`), which `marg dev` and `marg serve` keep up to date (else run
  `marg route:types`).
- `marg route:list` shows what each route binds: `:post(slug)` when not by id, and `not scoped`.
- Nest's own `@Controller()` routes follow Nest's rules: no binding there. Use `@Param()`.

## Request classes as parameters

Type a parameter with a request class. Marg checks who may and validates the input first:

```ts
store(request: StorePostRequest) {
  return Post.create(request.validated())
}
```

Every parameter needs something that fills it: a request class, a model (route model binding) or
a Nest decorator (`@Param()`, `@Query()`, `@Body()`, your own). A parameter nothing fills (an
interface, `id: string` without `@Param('id')`, a service) stops start-up and `marg build`, with a
message that says what to use.
One that may be missing (`page?: string`, `page = '1'`) is fine.

More in [Requests and validation](requests-and-validation.md).

## Nest decorators

`@Get()`, `@Post()` and friends still work, for teams that like them. `marg route:list`
shows those routes too. These controllers follow Nest's rules: Marg does not check their parameters.
Outside `/api` they use cookies, so a `@Post()` there is CSRF-checked like a `routes/web.ts` route
(a webhook: see [Webhooks](auth-and-policies.md#webhooks)).

Next: [Requests and validation](requests-and-validation.md)
