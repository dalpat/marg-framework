# Structure

A new app looks like this:

```
bootstrap/app.ts        the app: export default createApp()
config/                 config, one file per topic (config/app.ts is Config.app)
routes/api.ts           API routes; every path starts with /api
routes/web.ts           (optional) routes with no prefix; always cookie sessions
src/http/controllers/   controllers, like PostController
src/http/requests/      request classes (validation + who may), like StorePostRequest
src/policies/           policies, like PostPolicy
src/services/           plain classes, like PostService
src/models/             models, like Post (table: posts)
src/console/            your own commands (marg posts:prune)
database/migrations/    migrations: YYYY_MM_DD_HHMMSS_name.ts
database/types.ts       the tables, generated from the migrations (commit it, never edit)
database/factories/     fake data for tests and seeders
database/seeders/       marg db:seed runs DatabaseSeeder
resources/js/           the React frontend (resources/css: Tailwind)
public/                 files served as they are (public/build: the built frontend)
tests/feature/          tests that send requests to the app
tests/unit/             tests of plain code, no app
AGENTS.md               the full reference (CLAUDE.md points to it)
```

## Rules of thumb

- Make files with `marg make:…`: right folder, right shape.
- One class per file. The file name is the class name.
- Imports between app files are relative and end in `.js`:
  `import { Post } from '../../models/Post.js'`.
- No Nest module to edit. Marg finds controllers and what they need.

## Services and injection

A service is a plain class. Ask for it in a constructor; no `@Injectable()`:

```ts
// src/services/PostService.ts
export class PostService {
  all() {
    return Post.all()
  }
}

// src/http/controllers/PostController.ts
export class PostController {
  constructor(private posts: PostService) {}

  index() {
    return this.posts.all()
  }
}
```

- Only classes can be injected. An interface, a union or a missing type stops start-up with a
  message that names the file and parameter.
- Export each class you inject.

## The Nest way still works

A Marg app is a real Nest app. Add Nest modules in `bootstrap/app.ts`:

```ts
import { createApp } from 'marg/core'

export default createApp({ imports: [MyNestModule] })
```

Guards, pipes, interceptors and decorators keep working.

Next: [Routing and controllers](routing-and-controllers.md)
