# AGENTS.md

This is a Marg app: the Laravel way of working, on NestJS. It is a real
NestJS app underneath (HTTP engine: Express).

## Commands

```bash
marg serve              # run the app (backend only); it restarts when a file changes
pnpm install            # install packages
pnpm exec tsc --noEmit  # type check
```

The app listens on `PORT` from `.env` (default 3000).

## Where things go

```
bootstrap/app.ts            the app: `export default createApp()` (add extra Nest modules in `imports`)
routes/api.ts               API routes; every path here starts with /api
routes/web.ts               (optional) routes with no prefix
src/http/controllers/       controllers, one class per file, named like PostController
```

## Add an endpoint

1. Create `src/http/controllers/PostController.ts`:

   ```ts
   import { Controller } from 'marg/http'

   export class PostController extends Controller {
     index() {
       return { posts: [] }
     }
   }
   ```

2. Add one line to `routes/api.ts`:

   ```ts
   Route.get('/posts', [PostController, 'index'])
   ```

That is all: there is no Nest module to edit. Marg finds the controller and builds the module.

## Rules

- Routes live in route files, not in decorators. `[PostController, 'index']` is type-checked: a
  wrong method name is a TypeScript error.
- `Route.group({ prefix: '/admin' }, () => { … })` puts a prefix in front of a set of routes.
- What a controller method returns is sent as JSON.
- Imports between app files use relative paths ending in `.js` (ESM), for example
  `'../src/http/controllers/PostController.js'`.
- Constructor injection: a class with constructor parameters needs a class decorator, so that
  TypeScript records the parameter types. Use Nest's `@Injectable()` from `@nestjs/common`.
  If it is missing, Marg stops at start-up and names the class.
- The Nest way always works too: Nest modules (in `imports` in `bootstrap/app.ts`), guards, pipes,
  interceptors and decorators.
