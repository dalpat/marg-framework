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

## Middleware

Middleware runs before (and after) the controller: check something, stop the request, or change
the response. Two are built in, by name:

- `'auth'`: only logged-in users (a session cookie or a Bearer token). Guests get 401
  `{ "message": "Unauthenticated." }`.
- `'guest'`: only guests. Logged-in users get 403 `{ "message": "Already authenticated." }`.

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

Next: [Requests and validation](requests-and-validation.md)
