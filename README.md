# Marg

**Marg** (मार्ग, Sanskrit for "the way") is a Laravel-inspired [NestJS](https://nestjs.com) framework.
Route files, models, migrations, request classes, policies, auth and a `marg` CLI, in TypeScript.

> **Status: 0.1 beta.** It works end to end, but the API can still change between `0.x`
> versions (like Laravel's Rust and Go ports). Read the [changelog](packages/marg/CHANGELOG.md)
> before you update.

## Quickstart (30 seconds)

Needs Node.js 24+ (pnpm is used when it is there, else npm).

```bash
curl -fsSL https://github.com/dalpat/marg-framework/releases/latest/download/install.sh | sh
```

```bash
marg new my-app   # SQLite, auth endpoints and a React page, ready to run
cd my-app
marg dev          # open http://localhost:3000
```

Windows (PowerShell): `irm https://github.com/dalpat/marg-framework/releases/latest/download/install.ps1 | iex`

Options: `--database=pgsql|mysql|mariadb`, `--auth=none`, `--frontend=none`, `--git`.

## A tiny tour

```ts
// routes/api.ts: every route in one place (paths start with /api)
Route.get('/posts', [PostController, 'index'])
Route.post('/posts', [PostController, 'store']).middleware('auth')
```

```ts
// src/http/controllers/PostController.ts: a plain class, no Nest module to edit
export class PostController {
  index() {
    return Post.query().with('user').latest().paginate(15)
  }

  store(request: StorePostRequest) {
    return Post.create({ ...request.validated(), userId: Auth.userOrFail().id })
  }
}
```

```ts
// src/models/Post.ts: no field list, the fields come from the migrations
export class Post extends Model<'posts'> {
  user() {
    return this.belongsTo(User)
  }
}
```

```ts
// src/http/requests/StorePostRequest.ts: who may, and what they must send
export class StorePostRequest extends FormRequest {
  authorize() {
    return authenticated()
  }

  rules() {
    return { title: rule.string().required().max(255) }
  }
}
```

```ts
// tests/feature/posts.test.ts: each test gets its own app and database transaction
test('a user can write a post', async ({ app }) => {
  const user = await User.factory().create()

  const response = await app.actingAs(user).postJson('/api/posts', { title: 'Hello' })

  response.assertCreated().assertJsonPath('title', 'Hello')
  await app.assertDatabaseHas('posts', { title: 'Hello', userId: user.id })
})
```

Make these files with `marg make:model Post --all`.

## Docs

- [User guide](docs/guide/index.md): getting started, routing, models, auth, testing, deployment
- Every new app has an `AGENTS.md`: the full reference, for you and your AI agent
- [Philosophy](docs/PHILOSOPHY.md) and [design](docs/DESIGN.md)

## How it relates to Laravel and NestJS

- **Laravel** is the model: the same folders, names and commands (`make:model`, `migrate`,
  `FormRequest`, policies, `Auth`, `Cache`, `Log`). Like Laravel's Rust and Go ports, it keeps
  the way of working, not the PHP.
- **NestJS** is the engine. A Marg app is a real Nest app (Express): Nest modules, guards, pipes,
  interceptors and decorators still work. Marg writes the Nest wiring for you.
- **What Marg adds:** route files, constructor injection without `@Injectable()`, a typed ORM on
  Kysely with types built from your migrations, typed validation and policies, Sanctum-style
  auth, testing helpers, a React starter with one deploy.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).

```
packages/marg/   the one published package (imported as marg/http, marg/orm, …) and the CLI
starter/         the app template used by `marg new` (copied into the package at build time)
docs/            guide, design, philosophy, research, reviews
spikes/          throwaway experiments (not part of the framework)
```

## License

[MIT](LICENSE)
