# marg

A Laravel-inspired [NestJS](https://nestjs.com) framework: route files, models, migrations,
request classes, policies, auth and a `marg` CLI, in TypeScript.

> **0.1 beta.** The API can still change between `0.x` versions. See the
> [changelog](https://github.com/dalpat/marg-framework/blob/main/packages/marg/CHANGELOG.md).

## Start

Needs Node.js 24+.

```bash
curl -fsSL https://github.com/dalpat/marg-framework/releases/latest/download/install.sh | sh
marg new my-app
cd my-app
marg dev        # http://localhost:3000
```

Or, without installing anything: `npx marg@latest new my-app`.

## A taste

```ts
// routes/api.ts
Route.get('/posts', [PostController, 'index'])

// src/http/controllers/PostController.ts
export class PostController {
  index() {
    return Post.query().with('user').latest().paginate(15)
  }
}

// src/models/Post.ts: fields come from the migrations
export class Post extends Model<'posts'> {
  user() {
    return this.belongsTo(User)
  }
}
```

## What is inside

One package; import the parts you need:

| Import            | What                                             |
| ----------------- | ------------------------------------------------ |
| `marg/core`       | `createApp`, `Config`, `defineConfig`, `now`     |
| `marg/http`       | `Route`, `FormRequest`, `Controller`             |
| `marg/validation` | `rule`, `validate`, `ValidationException`        |
| `marg/orm`        | `Model`, `factory`, `seeder`                     |
| `marg/db`         | `migration`, `DB` (transactions, Kysely)         |
| `marg/auth`       | `Auth`, `Hash`, `Authenticatable`, `can`, `deny` |
| `marg/cache`      | `Cache`, `RateLimiter`                           |
| `marg/log`        | `Log`                                            |
| `marg/testing`    | `test`, `expect` and the test client             |
| `marg/console`    | `command`, `argument`, `option`                  |
| `marg/vite`       | the Vite plugin for the frontend                 |

The `marg` command: `new`, `dev`, `serve`, `build`, `start`, `test`, `migrate`, `make:*`,
`route:list` and your own commands. Run `marg list`.

## Docs

- [User guide](https://github.com/dalpat/marg-framework/blob/main/docs/guide/index.md)
- Each new app has `AGENTS.md`: the full reference for this version
- [Source and issues](https://github.com/dalpat/marg-framework)

## License

MIT
