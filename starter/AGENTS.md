# AGENTS.md

This is a Marg app: the Laravel way of working, on NestJS. It is a real
NestJS app underneath (HTTP engine: Express).

## Commands

```bash
marg serve              # run the app (backend only); it restarts when a file changes
marg build              # compile to dist/ for production
pnpm install            # install packages
pnpm exec tsc --noEmit  # type check
```

The app listens on `PORT` from `.env` (default 3000). `marg serve` restarts when `.env` changes.

## Where things go

```
bootstrap/app.ts            the app: `export default createApp()` (add extra Nest modules in `imports`)
config/                     config, one file per topic (config/app.ts is `Config.app`)
config/index.ts             lists every config file, so `Config` is typed
routes/api.ts               API routes; every path here starts with /api
routes/web.ts               (optional) routes with no prefix
src/http/controllers/       controllers, one class per file, named like PostController
src/services/               services (plain classes), named like PostService
```

## Add an endpoint

1. Create `src/http/controllers/PostController.ts`:

   ```ts
   export class PostController {
     index() {
       return { posts: [] }
     }
   }
   ```

   A controller is a plain class. Extending `Controller` from `marg/http` is optional.

2. Add one line to `routes/api.ts`:

   ```ts
   Route.get('/posts', [PostController, 'index'])
   ```

That is all: there is no Nest module to edit. Marg finds the controller and builds the module.

## Services and constructor injection

A service is a plain class. Put what a class needs in its constructor, and Marg gives it to you:

```ts
// src/services/PostService.ts
export class PostService {
  all() {
    return []
  }
}

// src/http/controllers/PostController.ts
import type { PostService } from '../../services/PostService.js'

export class PostController {
  constructor(private posts: PostService) {}

  index() {
    return { posts: this.posts.all() }
  }
}
```

- No `@Injectable()`, no Nest module and no `providers` list. Marg reads the constructor types
  from the source and registers the classes a controller needs (and what those need).
- `import type` works, and so do default exports and classes from packages (like Nest's `ModuleRef`).
- Export each class you inject (`export class`).
- Only classes can be injected. These stop the app at start-up with a message that names the file,
  class and parameter: an interface or a type alias, a parameter with no type, a union like
  `Clock | null`, a class that is not exported. For an interface or a value, use Nest's
  `@Inject(TOKEN)` on the parameter and provide the token in a Nest module.
- A class that a Nest module in `bootstrap/app.ts` exports comes from that module; Marg does not
  register a second one.

## Config

Values come from `.env` (copy `.env.example`). Real environment variables win over `.env`.

1. Add a file, for example `config/services.ts`. Read `.env` only through the `env` argument:

   ```ts
   import { defineConfig } from 'marg/core'

   export default defineConfig((env) => ({
     stripe: {
       key: env.require('STRIPE_KEY'), // required: the app does not start without it
       timeoutSeconds: env.integer('STRIPE_TIMEOUT', 10),
     },
   }))
   ```

   Readers: `env.string`, `env.integer`, `env.number`, `env.boolean`, `env.list` (comma
   separated), `env.require`. With a default the value is always set; without one it may be
   `undefined`. An empty value counts as not set.

2. Add one line to `config/index.ts` (this gives `Config.services` its types):

   ```ts
   export { default as services } from './services.js'
   ```

3. Read it anywhere: `import { Config } from 'marg/core'`, then `Config.services.stripe.key`.
   Keys and values are typed (a typo is a TypeScript error), and config is read-only.

- Bad or missing values stop the app at start-up with one list of every problem, for example
  `PORT must be an integer, got 'abc'` or `STRIPE_KEY is required`.
- There is no global `env()`: app code reads `Config`, never `process.env`.
- Nest code can use `ConfigService` from `@nestjs/config`: `configService.get('app.name')`.

## Rules

- Routes live in route files, not in decorators. `[PostController, 'index']` is type-checked: a
  wrong method name is a TypeScript error.
- `Route.group({ prefix: '/admin' }, () => { … })` puts a prefix in front of a set of routes.
- What a controller method returns is sent as JSON.
- Imports between app files use relative paths ending in `.js` (ESM), for example
  `'../src/http/controllers/PostController.js'`.
- Constructor injection needs no decorator: a plain class with constructor parameters just works
  (see "Services and constructor injection").
- The Nest way always works too: Nest modules (in `imports` in `bootstrap/app.ts`), guards, pipes,
  interceptors and decorators.
