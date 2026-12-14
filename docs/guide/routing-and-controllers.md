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
- Middleware: `auth` (a session cookie or a Bearer token; guests get 401) and `guest`
  (logged-in users get 403).
- `routes/web.ts` (optional): no `/api` prefix, always uses cookie sessions.

See every route:

```bash
marg route:list                 # also --path=posts, --method=GET, --json
```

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
