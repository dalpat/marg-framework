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
- Groups share a prefix and middleware: `Route.group({ prefix: '/admin', middleware: ['auth'] }, …)`.
- One route: `Route.get('/me', [UserController, 'show']).middleware('auth')`.
- `routes/web.ts` (optional): no `/api` prefix, always uses cookie sessions.

See every route:

```bash
marg route:list                 # also --path=posts, --method=GET, --json
```

Its `Kind` column says `web` (cookies + CSRF) or `api` (Bearer tokens; cookies + CSRF only from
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
  the same as elsewhere: 401 `{ "message": "Unauthenticated." }`, 403 like a policy's denial,
  others Nest's `{ "message", "error", "statusCode" }`.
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
2. Middleware, in the order above (`auth` and `guest` too).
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
import { HttpCode, Param } from '@nestjs/common'
import { Post } from '../../models/Post.js'

export class PostController {
  index() {
    return Post.query().latest().paginate(15)
  }

  async show(@Param('post') id: string) {
    return Post.findOrFail(Number(id)) // not found: 404
  }

  @HttpCode(204)
  async destroy(@Param('post') id: string) {
    const post = await Post.findOrFail(Number(id))
    await post.delete()
  }
}
```

- Make one: `marg make:controller PostController` (`--api` for the five REST methods,
  `--model=Post` for a full API controller with requests and a policy).
- Extending `Controller` from `marg/http` is optional.
- Route parameters: Nest's `@Param('post')`. `@Query()` and `@Body()` work too.
- Status codes: `POST` answers 201, the rest 200. Change it with Nest's `@HttpCode(204)`.
- Errors: throw Nest's exceptions (`NotFoundException`, `ForbiddenException`, …).
  `TooManyRequestsException` (429) is in `marg/http`.

## Request classes as parameters

Type a parameter with a request class. Marg checks who may and validates the input first:

```ts
store(request: StorePostRequest) {
  return Post.create(request.validated())
}
```

Every parameter needs something that fills it: a request class or a Nest decorator (`@Param()`,
`@Query()`, `@Body()`, your own). A parameter nothing fills (an interface, `id: string` without
`@Param('id')`, a service) stops start-up and `marg build`, with a message that says what to use.
One that may be missing (`page?: string`, `page = '1'`) is fine.

More in [Requests and validation](requests-and-validation.md).

## Nest decorators

`@Get()`, `@Post()` and friends still work, for teams that like them. `marg route:list`
shows those routes too. These controllers follow Nest's rules: Marg does not check their parameters.
Outside `/api` they use cookies, so a `@Post()` there is CSRF-checked like a `routes/web.ts` route
(a webhook: see [Webhooks](auth-and-policies.md#webhooks)).

Next: [Requests and validation](requests-and-validation.md)
