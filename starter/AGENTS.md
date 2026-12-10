# AGENTS.md

This is a Marg app: the Laravel way of working, on NestJS. It is a real
NestJS app underneath (HTTP engine: Express).

## Commands

```bash
marg serve              # run the app (backend only); it restarts when a file changes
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
- Constructor injection: a class with constructor parameters needs a class decorator, so that
  TypeScript records the parameter types. Use Nest's `@Injectable()` from `@nestjs/common`.
  If it is missing, Marg stops at start-up and names the class.
- The Nest way always works too: Nest modules (in `imports` in `bootstrap/app.ts`), guards, pipes,
  interceptors and decorators.
