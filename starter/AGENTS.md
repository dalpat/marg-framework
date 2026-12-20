# AGENTS.md

This is a Marg app (a Laravel-inspired NestJS framework). It is a real
NestJS app underneath (HTTP engine: Express).

## Commands

```bash
marg dev                # run the app and the frontend on one URL, with hot reload
marg serve              # run the app (backend only); it restarts when a file changes
marg build              # build for production: dist/ (and the frontend: public/build/)
marg start              # run the built app (production)
marg test               # run the tests once (`marg test --watch`, `marg test tests/feature/posts`)
marg list               # every command, yours too (`marg <command> --help`: its options)
marg route:list         # every route, web or api (`--path=posts`, `--method=GET`, `--json`)
marg migrate            # run the migrations that have not run yet
marg migrate:rollback   # undo the last batch of migrations
marg db:types           # write database/types.ts from the migrations (no database needed)
marg db:types --check   # fail when database/types.ts is out of date (for CI)
marg db:seed            # run database/seeders/DatabaseSeeder (in one transaction)
marg migrate:fresh --seed   # drop every table, migrate, then seed
marg key:generate       # new APP_KEY in .env (it signs the cookies; logs everyone out)
marg auth:prune-tokens  # delete API tokens that expired more than 24 hours ago
marg cache:clear        # remove every cache item and lock (`marg cache:clear redis`: one store)
marg cache:prune        # delete expired cache items and locks (database store)
pnpm install            # install packages
pnpm check              # format + lint (Biome) + type checks; `pnpm check:fix` fixes format and lint
```

### Make files with `marg make:` (always)

They write the file in the right folder, in the right shape, and never write over a file
(`--force` does).

```bash
marg make:model Post --all          # model + migration, factory, seeder, policy, requests, API controller
marg make:model Post -mfsc          # pick: -m migration, -f factory, -s seeder, -c controller,
                                    #       -p policy, -R requests (Store/UpdatePostRequest), --api
marg make:controller PostController --api      # or --model=Post; prints the routes to add
marg make:request StorePostRequest  # authorize() says no until you say who may
marg make:middleware EnsureSubscribed          # src/http/middleware: handle(request, next)
marg make:policy PostPolicy --model=Post       # also names it in the model's extends line
marg make:test PostTest             # tests/feature/post.test.ts (--unit: tests/unit/)
marg make:command PrunePosts        # src/console/PrunePosts.ts, the command posts:prune
marg make:migration create_posts_table         # new migration in database/migrations
marg make:seeder PostSeeder         # new seeder in database/seeders
marg make:factory PostFactory       # new factory in database/factories
marg stub:publish                   # copy the templates to stubs/; make: then uses yours
```

- `make:model -m` updates `database/types.ts` at once, so the new model type-checks.
- Routes are never added for you: `make:controller --api` (and `--all`) prints the lines to add
  to `routes/api.ts`.
- A new policy denies everything: write each rule (return `true` to allow).
```

The app listens on `PORT` from `.env` (default 3000). `marg dev` and `marg serve` restart the app
when `.env` changes.

## Where things go

```
bootstrap/app.ts the app: `export default createApp()` (add extra Nest modules in `imports`)
config/ config, one file per topic (config/app.ts is `Config.app`)
config/index.ts lists every config file, so `Config` is typed
routes/api.ts API routes; every path here starts with /api
routes/web.ts (optional) routes with no prefix
src/http/controllers/ controllers, one class per file, named like PostController
src/http/requests/ request classes (validation + who may), named like StorePostRequest
src/http/middleware/ middleware: classes with handle(request, next), named like EnsureSubscribed
src/policies/ policies (who can do what to a model), named like PostPolicy
src/services/ services (plain classes), named like PostService
src/models/ models, one class per file, named like Post (table: posts)
src/console/ your own commands (`marg posts:prune`), one per file
database/migrations/ migrations, one file each: YYYY_MM_DD_HHMMSS_name.ts
database/types.ts the tables, generated from the migrations (do not edit; commit it)
database/factories/ model factories (fake data), named like UserFactory
database/seeders/ seeders; `marg db:seed` runs DatabaseSeeder
resources/js/ the frontend (React + TypeScript): main.tsx starts it, App.tsx is the page
resources/css/app.css styles (Tailwind)
resources/views/app.html the HTML page the frontend runs in
public/ files served as they are (public/build/: the built frontend)
tests/feature/ feature tests (requests to the app): posts.test.ts
tests/unit/ unit tests (plain functions and classes, no app)
stubs/ (optional, from `marg stub:publish`) your templates for `marg make:`

````

## Add an endpoint

1. Create `src/http/controllers/PostController.ts` (`marg make:controller PostController`):

   ```ts
   export class PostController {
     index() {
       return { posts: [] }
     }
   }
````

A controller is a plain class. Extending `Controller` from `marg/http` is optional.

2. Add one line to `routes/api.ts`:

   ```ts
   Route.get('/posts', [PostController, 'index'])
   ```

That is all: there is no Nest module to edit. Marg finds the controller and builds the module.

## Middleware

A plain class with `handle(request, next)` (`marg make:middleware EnsureEmailDomain`). Constructor
injection works. Attach it by class; parameters are type-checked against `handle()`:

```ts
// src/http/middleware/EnsureEmailDomain.ts
import { Auth } from 'marg/auth'
import { abort, type Next, type Request } from 'marg/http'

export class EnsureEmailDomain {
  async handle(_request: Request, next: Next, domain: string) {
    if (!Auth.user()?.email.endsWith(`@${domain}`)) abort(403) // stop: abort(status, message?)
    const response = await next() // the controller runs here
    return response.header('X-Domain', domain) // after the controller; always return it
  }
}

// routes/api.ts (the starter's /hello, now for example.com users only)
Route.get('/hello', [HelloController, 'index']).middleware([EnsureEmailDomain, 'example.com'])
```

- Answer without the controller: `return response({ message: 'Down.' }, 503)` (from `marg/http`).
  A controller may return `response(body, status)` too.
- For many routes, in `bootstrap/app.ts`:
  `createApp({ middleware: { global: [...], api: [...], web: [...] } })`. `global` runs for every
  matched route (not for 404s).
- Order: `global`, `api`/`web`, `Route.group()`'s, the route's own; each as written. Doubles in
  the group and route lists run once; a class in `global` and in a route's list runs twice.
- It runs after Nest's guards and before request classes are validated. `marg route:list` shows
  it.
- Rate limits are values: `.middleware(Throttle.perMinute(60))`, `Throttle.per(5, '10 minutes')`,
  `.and(Throttle.perDay(100))`, `.by(() => Auth.user()?.teamId ?? 0)` (never a client-chosen
  key), `.bucket('name')`, `.global()`. Per user, else per IP; 429 with `Retry-After`. Routes using
  the same value share one counter. `CACHE_STORE=memory` counts per process.

## CORS

- `config/cors.ts`: which other sites' pages may call `api/*`. `CORS_ALLOWED_ORIGINS` in `.env`
  (comma list, like `https://app.example.com`; default every site).
- For their JavaScript to read the limit headers: `exposedHeaders: ['X-RateLimit-Limit',
  'X-RateLimit-Remaining', 'X-RateLimit-Reset', 'Retry-After']`.
- Other sites send Bearer tokens, no cookies (`credentials: false`). Your own frontend on another
  host: `credentials: true` + `CORS_ALLOWED_ORIGINS` + `STATEFUL_DOMAINS`, `GET /api/user` first.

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

## Database

SQLite by default (`database/database.sqlite`, nothing to install). PostgreSQL, MySQL and MariaDB
work too: their drivers are already installed.

### Make a migration

```bash
marg make:migration create_posts_table             # guesses: creates the table posts
marg make:migration add_votes_to_posts_table       # guesses: changes the table posts
marg make:migration whatever --create=posts        # or say it: --create=table / --table=table
```

Edit the new file in `database/migrations/`. Every migration has `up` and `down` (`down` undoes
`up`). Names are the database's own, in snake_case:

```ts
import { migration } from 'marg/db'

export default migration({
  up: (schema) =>
    schema.create('posts', (table) => {
      table.id()
      table.foreignId('user_id').constrained().cascadeOnDelete() // points to users.id
      table.string('title')
      table.text('body').nullable()
      table.boolean('published').default(false)
      table.timestamps() // created_at, updated_at
    }),

  down: (schema) => schema.drop('posts'),
})
```

- Columns: `id`, `string(name, length = 255)`, `text`, `mediumText`, `longText`, `integer`, `bigInteger`, `boolean`,
  `decimal(name, 8, 2)`, `date`, `dateTime`, `timestamp`, `json`, `foreignId`, `timestamps()`.
- Modifiers: `.nullable()`, `.default(value)`, `.unique()`, `.index()`. Columns are NOT NULL
  unless `.nullable()`.
- Foreign keys: `foreignId('user_id').constrained()` (table guessed from the name, or
  `.constrained('authors')`), then `.cascadeOnDelete()`, `.nullOnDelete()`,
  `.restrictOnDelete()`. On existing columns: `table.foreign('author_id').references('id').on('users')`.
- Change a table: `schema.table('posts', (table) => { … })` with new columns,
  `table.string('title', 500).nullable().change()` (give the full new definition),
  `renameColumn`, `dropColumn`, `index`, `unique`, `dropIndex`, `dropUnique`, `foreign`,
  `dropForeign` (by name, or by columns: `table.dropForeign(['user_id'])`).
- Tables: `schema.create`, `schema.table`, `schema.drop`, `schema.dropIfExists`,
  `schema.rename`, `schema.hasTable`, `schema.hasColumn`.
- Migration files run from the TypeScript source (Node removes the types), so no enums,
  namespaces or constructor parameter properties in them. A production server with only
  `dist/` runs the compiled files.
- SQLite can't change every part of a table; Marg fixes that for you (it rebuilds the table and
  keeps the rows, indexes, foreign keys and triggers; a raw-SQL table with `CHECK`, `COLLATE`,
  `STRICT` or `WITHOUT ROWID` is refused with an error rather than losing them). Adding a NOT NULL column without a default to an existing table is an error:
  add `.default(…)` or `.nullable()`.

### Migrate and roll back

```bash
marg migrate                    # runs new migrations as one batch; asks to create a missing database
marg migrate:status             # what ran, in which batch, what is pending
marg migrate:rollback           # undoes the last batch (runs `down`)
marg migrate:rollback --step=2  # undoes the last 2 migrations
marg migrate:fresh              # drops every table, then runs every migration (deletes all data)
```

With `APP_ENV=production` these ask first; add `--force` to skip the question (for deploy
scripts). Each migration runs in a transaction on PostgreSQL and SQLite: a failing one leaves
nothing behind (MySQL and MariaDB can't undo table changes).

### Switch the database: one line in `.env`

```bash
DB_CONNECTION=pgsql   # sqlite (default), pgsql, mysql or mariadb
```

Then give the server, either as the parts (defaults shown) or as one URL:

```bash
DB_HOST=127.0.0.1
DB_PORT=5432          # 3306 for mysql and mariadb
DB_DATABASE=marg
DB_USERNAME=root
DB_PASSWORD=

DATABASE_URL=postgres://user:password@127.0.0.1:5432/my_app   # when set, it wins over the parts
```

`DATABASE_URL` (like Laravel's `url`) wins over the `DB_*` parts; parts it leaves out come from
`DB_*`. Its scheme (`postgres://`, `mysql://`, `mariadb://`, `sqlite:`) also picks the driver.
TLS: `?sslmode=require` (or `verify-ca`, `verify-full`; `&sslrootcert=ca.pem`) in the URL, or
`DB_SSLMODE` / `DB_SSLROOTCERT`. Any other URL parameter, and `sslmode=prefer`, is an error.
Dates are stored as `APP_TIMEZONE`'s wall time (default `UTC`), the same on every database.
Then run `marg migrate`. If the app can't reach the database, start-up and `migrate` say which
host failed and which `.env` keys to check.

### Types come from the migrations

`database/types.ts` is generated from the migration files: `marg db:types` replays them in
memory (no database needed) and writes one interface per table (`UsersTable`) with the
database's own snake_case names, `DB` with every table, and `Casts`. The same migrations always
give the same file, on every machine and for every database.

- `marg serve` keeps it fresh: it rewrites the file as soon as a file in `database/migrations/`
  is added, changed or removed (even before `marg migrate`). `marg migrate` does not write types.
- Commit it, like a lock file, so type checks work without a database. In CI, run
  `marg db:types --check`: it fails (and says which tables and columns differ) when the file
  does not match the migrations. `marg build` runs the same check.
- Data steps in a migration (models, `DB`) do not run during the replay; only schema calls count.
- A migration that runs raw SQL (`` sql`…` ``, `DB.kysely().schema…`) can't be replayed: Marg
  warns. Then use `marg db:types --from-database` (reads a migrated database; run it again
  after each `marg migrate`). `--check` and `marg serve` leave a file made that way alone.
- `Model<'posts'>` before the table is in the file is a type error that says
  `Table 'posts' is not in database/types.ts. Run: marg db:types`.

For a query the models do not cover, `DB.kysely()` (from `marg/db`) is Kysely, typed from
`database/types.ts` (snake_case names, values as the driver gives them, with no casts: a boolean
is `boolean | number`, a date `Date | string`). Values are always sent as parameters:

```ts
import { DB } from 'marg/db'

const posts = await DB.kysely().selectFrom('posts').select(['id', 'title']).execute()
```

## Models

### Define a model

```ts
// src/models/Post.ts
import { Model, type Query } from 'marg/orm'
import { Comment } from './Comment.js'
import { Tag } from './Tag.js'
import { User } from './User.js'

export class Post extends Model<'posts'> {
  author() {
    return this.belongsTo(User) // posts.author_id → users.id (key from the method name)
  }

  comments() {
    return this.hasMany(Comment) // comments.post_id
  }

  tags() {
    return this.belongsToMany(Tag) // pivot table post_tag (post_id, tag_id)
  }

  scopePublished(query: Query<Post>) {
    return query.where('published', true) // Post.query().published()
  }
}
```

- No field list: the fields come from `database/types.ts`, which comes from the migrations
  (`marg serve` updates it when a migration changes; else run `marg db:types`). Fields are
  camelCase (`post.authorId`); the database is snake_case (`author_id`).
- The table is the plural of the class name (`Post` → `posts`, `Person` → `people`). Another
  name: `static override table = 'blog_posts'`, and use it in `Model<'blog_posts'>`.
- Keys are guessed like Laravel. Give them when they differ: `this.belongsTo(User, 'userId')`,
  `this.hasMany(Comment, 'postId')`, `this.belongsToMany(Tag, 'post_tag', 'post_id', 'tag_id')`.
- Casts are automatic from the column types, the same on every database: `boolean` columns are
  `true`/`false`, date and time columns are `Date`, `json` columns are the parsed value, `decimal`
  columns are exact text (`'10.50'`). Other columns: integers are `number`, strings and text are
  `string`. There is no `casts` list. A change inside a JSON value (`post.meta.theme = 'dark'`)
  is saved by `save()`.
- `static override hidden = ['password']` leaves fields out of JSON. `createdAt`/`updatedAt`
  are filled when you save (turn off: `static override timestamps = false`).
- Names are typed: a wrong column, relation or scope name is a TypeScript error.
- A model with a policy names it second: `Model<'posts', PostPolicy>` (see Policies).

### Query

```ts
const posts = await Post.query().where('published', true).with('author').latest().take(10).get()
const post = await Post.findOrFail(id) // not found → Nest answers 404
const first = await Post.firstWhere('votes', '>', 100) // or null
const page = await Post.query().with('author').paginate(15) // page from ?page=, else 1
```

Also: `Post.all()`, `find` (null when missing), `first`, `where({ … })`, `orWhere`, `whereIn`,
`whereNotIn`, `whereNull`, `whereNotNull`, `where((query) => …)` for brackets, `orderBy`,
`latest`/`oldest` (by `createdAt`), `take`/`skip`, `count`, `exists`, and on a query `update({ … })`
and `delete()`. A condition never widens a query: `undefined` (`where({ id: maybeId })`,
`where('id', undefined)`) and `where({})` throw a `ModelError` (use `null` for `IS NULL`;
`find(undefined)` and `find(Number('abc'))` are `null`), and values must be plain (text, number, boolean, `Date`, `null`;
objects and arrays only for JSON columns), in writes too. Return a model, a list or a page from a controller: it goes out as JSON with
camelCase keys. A page is `{ data, currentPage, perPage, total, lastPage, from, to, path,
firstPageUrl, lastPageUrl, nextPageUrl, prevPageUrl, links }` (URLs keep the other query values).

### Relations: always load them with `with`

```ts
const posts = await Post.query().with('author', 'comments.author').get()
posts[0].author.name // loaded: a User
await post.load('tags') // load on a model you already have
await post.comments().where('approved', true).get() // the method is a query
```

- **There is no lazy loading.** Reading a relation that was not loaded (`post.author.name`
  without `.with('author')`) is a TypeScript error, and at run time it throws an error that says
  to add `.with('author')`. Marg never runs a hidden query.
- Each relation in `with` is one extra query (`where id in (…)`).
- After `with('author')`, `post.author` is the data, so `post.author()` is not there on that
  object; query the relation from a plain model, or use `User.find(post.authorId)`.

### Create, update, delete

```ts
const post = await Post.create({ title: 'Hello', authorId: user.id })
await user.posts().create({ title: 'Hello' }) // sets authorId for you
post.title = 'New title'
await post.save() // saves only what changed
await post.update({ published: true })
await post.delete()
await Post.destroy([1, 2, 3])
await post.tags().attach([1, 2]) // also detach([…]) and sync([…])
```

- There are no `fillable`/`guarded` lists: writes take typed fields, so only pass validated
  input (`request.validated()`, see "Requests"), never the raw request body.

### Transactions

```ts
import { DB } from 'marg/db'

await DB.transaction(async () => {
  const post = await Post.create({ title: 'Hello', authorId: 1 })
  await post.tags().attach([1, 2])
}) // if anything throws, everything is undone
```

Everything inside (models, `DB.kysely()`, code in other files) uses the transaction
automatically; never pass a `trx`. A transaction inside a transaction is a savepoint. For
deadlocks: `DB.transaction(work, { attempts: 3 })`. Models also work inside migrations, on the
migration's own transaction.

### Factories and seeders

```ts
// database/factories/UserFactory.ts (make one: marg make:factory UserFactory)
const UserFactory = factory(
  User,
  (fake) => ({ name: fake.person.fullName(), email: fake.internet.email(), password: 'x' }),
  { unverified: () => ({ emailVerifiedAt: null }) }, // named states
)
export default UserFactory
declare module 'marg/orm' {
  interface ModelFactories {
    users: typeof UserFactory // lets User.factory() know the states
  }
}

// database/seeders/DatabaseSeeder.ts
export default seeder(async ({ call }) => {
  await User.factory().count(10).create()
  const user = await User.factory().unverified().has(Post.factory().count(3)).create()
  await Post.factory().for(user, 'author').create({ title: 'Pinned' })
  await call(TagSeeder) // another seeder
})
```

- `make()` builds models without saving; `create()` saves them. `count(n)` gives a list.
- A field can be another factory (`authorId: User.factory()`): it is created first.
- `fake` is `@faker-js/faker` (a dev dependency; production does not need it).
- `marg db:seed` runs `DatabaseSeeder`, `marg db:seed PostSeeder` one seeder; all in one
  transaction, so a failing seeder leaves nothing behind.

## Requests (validation)

A request class says who may make the request and what it must send:

```ts
// src/http/requests/StorePostRequest.ts
import { FormRequest } from 'marg/http'
import { rule } from 'marg/validation'
import { Post } from '../../models/Post.js'

export class StorePostRequest extends FormRequest {
  authorize() {
    return this.can('create', Post) // required: allowEveryone(), authenticated() or a policy check
  }

  rules() {
    return {
      title: rule.string().required().max(255).unique(Post, 'title'),
      body: rule.string().nullable(),
    }
  }
}

// src/http/controllers/PostController.ts: the parameter's type is enough (no decorator)
store(request: StorePostRequest) {
  return Post.create({ ...request.validated(), userId: Auth.id()! })
}
```

- `authorize()` runs first. Not allowed: 403 "This action is unauthorized.", and nothing is
  validated. It may be async. To keep a policy's own message or 404, return
  `this.inspect('update', post)` instead of `this.can(...)`.
- The input (JSON body + query string) is checked next. Failure: 422 with
  `{ "message": "The title field is required. (and 1 more error)", "errors": { "title": [...] } }`
  (nested fields use dots: `users.0.email`). Always JSON.
- `request.validated()` is typed from `rules()` and has **only** the fields the rules name.
  To pass it on, type it with `Validated` from `marg/validation`:
  `create(author: User, input: Validated<StorePostRequest>)`. Do not write an interface for it.
- An interface can't be a controller parameter (types are gone at run time, so Marg can't fill it).
  A parameter without a request class or a Nest decorator stops start-up and `marg build`.
- A field may be missing unless `.required()`. `null` needs `.nullable()`. For PATCH, use
  `.required().sometimes()`: a missing field is skipped, a sent one must not be empty.
- Rules: `rule.string()`, `integer()`, `number()`, `boolean()`, `date()` (gives a `Date`),
  `array(itemRule)`, `object({ … })`, `enum(['a', 'b'])` or `enum(MyEnum)`. Then `min`, `max`,
  `between` (characters, value or items), `email`, `url`, `regex`, `in([...])`, `confirmed`
  (`passwordConfirmation`), `unique(Post, 'title', { ignore: this.param('post') })`,
  `exists(User, 'id')`. Numbers and booleans sent as text (`'5'`, `'true'`) are converted.
- Messages: `.message('Please enter a :attribute.')` changes the message of the rule just
  before it; `.label('email address')` changes the field's name in every message.
- In a request class: `this.user()`, `this.param('post')`, `this.header('…')`, `this.ip()`, `this.can(…)`.
- Nest's `@Param()`, `@Query()`, `@Body()` still work next to a request parameter.
- A request class has no constructor parameters. `validate(rules, input)` (from
  `marg/validation`) validates anything else.

## Policies (authorization)

```ts
// src/policies/PostPolicy.ts
import { deny, denyAsNotFound } from 'marg/auth'

export class PostPolicy {
  constructor(private ownership: Ownership) {} // injection works, no @Injectable()

  async before(user: User, ability: string) {
    if (await user.hasRole('editor')) return true // true allows, false denies, undefined: ask the method
  }

  viewAny(user: User | null) {
    return true
  } // `| null`: guests may (else guests are denied)
  create(user: User) {
    return user.emailVerifiedAt !== null
  }
  update(user: User, post: Post) {
    return post.userId === user.id || deny('You do not own this post.')
  }
  delete(user: User, post: Post) {
    return post.userId === user.id || denyAsNotFound()
  } // 404
}

// src/models/Post.ts: the model names its policy second in its extends line
import type { PostPolicy } from '../policies/PostPolicy.js'

export class Post extends Model<'posts', PostPolicy> {}
```

- That one line links them: TypeScript knows the policy from `Post` and from a post, and Marg
  reads the line at start-up (`marg build` saves it). `import type` is enough. The user model
  takes a policy the same way: `Authenticatable<'users', UserPolicy>`.
- Checks are typed: a wrong ability name is a TypeScript error. `'create'` (a method with only
  the user) takes the class: `can('create', Post)`; `'update'` takes a post: `can('update', post)`.
- On the user: `await user.can('update', post)`, `user.cannot(…)`, `user.authorize(…)` (throws:
  403, the policy's message, or 404). The user model extends `Authenticatable<'users'>`.
- For the current request's user (guests too): `await authorize('update', post)` and
  `await can(...)` from `marg/auth` (in controllers and services), `this.can(...)` in requests.
- Methods may be async. Deny with `false`, `deny('message')` (403), `denyAsNotFound()` (404) or
  `denyWithStatus(401)`. There are no gates: checks that are not about a model use the user
  (`await user.hasRole('admin')`).
- Roles and permissions are normal models and tables (`user.roles()` with `belongsToMany`).
- App-wide check before every policy (like `Gate::before`), in `bootstrap/app.ts`:
  `createApp({ authorization: { before: async (user) => ((await user.hasRole('super-admin')) ? true : undefined) } })`.
  It is not called for guests.
- Marg warns at start-up about a file in `src/policies/` that no model names.

## Auth

Login is built in, the Laravel Sanctum way:

- **Your browser page** (same site): session cookie + CSRF. `api()` handles it.
- **API tools and mobile apps** (Insomnia, Postman, curl): the same `POST /api/login` or
  `/api/register` answers `{ user, token }`. Send `Authorization: Bearer <token>`. No cookies,
  no CSRF headers needed.
- `/api` uses cookies only for requests from your own site (`Origin`/`Referer` = `APP_URL`,
  localhost on `PORT`, or `STATEFUL_DOMAINS`). Other requests: cookies ignored, none set.
  `routes/web.ts` always uses cookies + CSRF, so a `POST` there from curl needs the token too.

### The endpoints (your code)

`marg new` (`--auth=api`, the default) adds them as normal app code: `AuthController`,
`TokenController`, and the request classes `RegisterRequest`, `LoginRequest`,
`CreateTokenRequest`.

| Route                       | What it does                                                                                 |
| --------------------------- | -------------------------------------------------------------------------------------------- |
| `POST /api/register`        | makes the user and logs in (browser: cookie; API tool: `{ user, token }`)                    |
| `POST /api/login`           | `{ email, password, remember?, deviceName? }` (browser: cookie; API tool: `{ user, token }`) |
| `POST /api/logout`          | ends the session (with a token: deletes that token)                                          |
| `GET /api/user`             | the logged-in user                                                                           |
| `GET`/`POST /api/tokens`    | list / make API tokens (the token text is shown once)                                        |
| `DELETE /api/tokens/:token` | revoke a token                                                                               |

Login: 5 tries a minute per email+IP, wrong password → 422. The token's name is `deviceName`, or
the client's name (like `Insomnia`). To remove the endpoints: delete those 5 files and their
routes in `routes/api.ts`. The core stays.

### Protect routes

```ts
Route.group({ middleware: ['auth'] }, () => {
  Route.post('/posts', [PostController, 'store']) // guests get 401 {"message":"Unauthenticated."}
})
Route.get('/me', [UserController, 'show']).middleware('auth')
Route.post('/login', [AuthController, 'login']).middleware('guest') // logged in: 403
```

`auth` accepts a session cookie or a Bearer token.

### The current user

```ts
import { Auth } from 'marg/auth'

Auth.user() // the User, or null for a guest
Auth.userOrFail() // the User (a guest gets 401): use it behind the auth middleware
Auth.id(), Auth.check(), Auth.guest(), Auth.viaRemember()
await Auth.attempt(email, password, { remember: true }) // true: logged in (new session id)
await Auth.login(user) // e.g. after register
await Auth.once(email, password) // true: logged in for this request only (no session)
await Auth.logout()
```

- API tools and mobile apps have no session: there `attempt()` and `login()` log in for that
  request only. `Auth.isApiClient()` is `true` for them: give them a token (the starter does).
- In a request class: `this.user()`. Policies get the same user (`user.can(...)`).
- It is `request.user` underneath, so Nest guards and Passport still work.

### Passwords

- `await Hash.make(password)` and `await Hash.check(password, user.password)` (from `marg/auth`).
- bcrypt, cost `BCRYPT_ROUNDS` (12). Login hashes again when the cost changes.
- `password` and `rememberToken` are `hidden` on `User`: never in JSON.

### API tokens

```ts
const { plainTextToken } = await user.createToken('my-phone', ['posts:read'])
// the client sends: Authorization: Bearer <plainTextToken>
user.tokenCan('posts:read') // the token's abilities; always true for a session login
await user.tokens().where('id', id).delete() // revoke one; .delete() on all revokes all
user.currentAccessToken() // the token of this request, or null
```

- Only a SHA-256 hash is stored. `createToken(name, abilities, { expiresAt })` for expiry.
- `GET`/`DELETE /api/tokens` need the session or a token with `*` (a `posts:read` token: 403).
- Expired tokens are rejected. `marg auth:prune-tokens` deletes old ones.

### Your frontend: cookies and CSRF

- Same domain: `POST /api/login`, then the browser sends the session cookie by itself.
- Every request that uses cookies (`routes/web.ts`, a Nest `@Post()` outside `/api`, or `/api`
  from your own site), any method but GET/HEAD/OPTIONS, must come from your own pages, cookie or
  not. It is checked before middleware and the controller. Browsers send `Sec-Fetch-Site:
  same-origin`, which passes. Otherwise send the header `X-XSRF-TOKEN` with the value of the
  `XSRF-TOKEN` cookie (`api()` and axios do this; the page sets the cookie).
  Failure: 403 `{"message":"CSRF token mismatch. Send the XSRF-TOKEN cookie's value as …"}`.
- Frontend on another host (like `app.example.com`)? Add it to `STATEFUL_DOMAINS`.
- API tools, mobile apps and other sites (not stateful) never need this. An `Authorization: Bearer`
  header changes nothing: a request from your own site is checked with or without it.
- **Webhooks** (calls from other servers): put them in `routes/api.ts` (no CSRF). A path outside
  `/api`: `createApp({ csrf: { except: ['stripe/*'] } })` in `bootstrap/app.ts`. Always check the
  provider's signature. Test them with `app.asApiClient()`: the default test client is your own
  browser page, so CSRF always passes for it.

### Settings

- Behind a load balancer: `TRUSTED_PROXIES=*` (or IPs/ranges), so `request.ip()` and links use
  `X-Forwarded-*` (like Laravel's TrustProxies). Default: nothing trusted.
- `.env`: `APP_URL` (your site; default `http://localhost:<PORT>`), `STATEFUL_DOMAINS` (more
  sites that use cookies, comma list), `APP_KEY` (signs the cookies; the app does not start
  without it; `marg new` sets it),
  `SESSION_DRIVER` (`database` or `memory`), `SESSION_LIFETIME` (minutes), `BCRYPT_ROUNDS`,
  `CACHE_LIMITER` (the cache store for rate limits; default: `CACHE_STORE`). More in `config/session.ts`.
- Tables (in the first migrations): `sessions`, `cache` and `cache_locks`, `personal_access_tokens`.

### Rate limiting

```ts
import { RateLimiter } from 'marg/cache'
import { TooManyRequestsException } from 'marg/http'

// Counts this try and checks the limit in one step (60 seconds); the work runs only if allowed.
const allowed = await RateLimiter.attempt(key, 5, async () => {
  /* the work; throw to refuse */
})
if (!allowed) {
  const seconds = await RateLimiter.availableIn(key)
  throw new TooManyRequestsException(`Try again in ${seconds} seconds.`, seconds) // 429
}
await RateLimiter.clear(key)
```

`tooManyAttempts` + `hit` later is not atomic (parallel tries all pass): limit with `attempt`.

### Advanced: your own way to find the user

`createApp({ auth: { user: (request) => … } })` in `bootstrap/app.ts` is tried when no session or
token gave a user (for example an API key header). Give the user or `null`.

## Cache

```ts
import { Cache } from 'marg/cache'

const posts = await Cache.remember('posts', '10 minutes', () => Post.all())
await Cache.put('key', value, '1 hour') // no lifetime: forever
const value = await Cache.get<Settings>('key') // or null; Cache.get('views', 0) with a default
await Cache.lock('reports', '10 seconds').run(async () => { … }) // one at a time; false if taken
```

- Also: `add` (only if missing, atomic), `forever`, `rememberForever`, `has`, `pull`, `forget`,
  `flush`, `increment`, `decrement`, `many`, `putMany`. Locks: `acquire()`, `release()`,
  `block('5 seconds', fn)`. A taken lock can't be taken again, even by the same `Lock` object.
- Lifetimes: `'30 seconds'`, `'10 minutes'`, `'1 hour'`, `'2 days'`, a number of seconds or a
  `Date`. A typo is a TypeScript error. 0 or less removes the key.
- Values are stored as JSON: `Date`s come back as `Date`s; a model comes back as its fields
  (no methods), on a hit and on a miss alike.
- `.env`: `CACHE_STORE` = `database` (default, the `cache` table), `memory` (one process; tests)
  or `redis` (`REDIS_URL`, or `REDIS_HOST`/`REDIS_PORT`/`REDIS_PASSWORD`). Another store:
  `Cache.store('redis')`. No cache tags.

## Log

```ts
import { Log } from 'marg/log'

Log.info('Order placed', { orderId: 42 })
Log.error('Payment failed', { error }) // an Error keeps its stack
Log.withContext({ tenant: tenant.id }) // added to every later line of this request
```

- Levels: `debug`, `info`, `notice`, `warning`, `error`, `critical`, `alert`, `emergency`.
- `.env` only: `LOG_LEVEL` (default `debug` when `APP_ENV=local`, else `info`), `LOG_FORMAT`
  (`text` or `json`), `LOG_CHANNEL` (`stderr`, `stdout`, `daily`, or a list: `stderr,daily`),
  `LOG_DAILY_DAYS` (14; files in `storage/logs/`).
- Every line of a request has its id (`X-Request-Id`, sent back in the response), method and path.
- Server errors (5xx) are logged with their stack; 4xx are not. SQL queries are `debug` lines.
- Nest's `new Logger('X').log(…)` writes through the same logger. Keys that name `password`,
  `secret`, `token`, `apiKey`, `privateKey`, `authorization`, `cookie` or `credential`
  (`password_confirmation` too, and in a `Map`/`Set`/`Headers`) are written as `[hidden]`. Text
  lines stay one line: newlines and terminal codes in a message are escaped (`\n`, `\x1b`).

## Testing

```ts
// tests/feature/posts.test.ts
import { test } from 'marg/testing'
import { User } from '../../src/models/User.js'

test('a user can create a post', async ({ app }) => {
  const user = await User.factory().create()

  const response = await app.actingAs(user).postJson('/api/posts', { title: 'Hi' })

  response.assertCreated().assertJsonPath('title', 'Hi')
  await app.assertDatabaseHas('posts', { title: 'Hi', userId: user.id })
})
```

- `marg test` runs Vitest. Import `test` (and `expect`, `describe`, `vi`) from `marg/testing`.
- Each test that asks for `app` gets its own app: its own database transaction (undone after the
  test), memory cache and sessions, and clock. No setup code. SQLite runs in memory; PostgreSQL
  and MySQL use a copy per worker (`<db>_test_1`, …), made and migrated by `marg test`.
- Requests: `get`, `getJson`, `post` (form), `postJson`, `put(Json)`, `patch(Json)`,
  `delete(Json)`; `withHeader`, `withHeaders`, `withToken`, `withCookie`. Cookies are kept between
  requests (a browser on your own site); CSRF passes on its own. A second browser: `app.newBrowser()`.
- An API tool instead (stateless `/api`, cookies ignored): `app.asApiClient()`; `withToken()` does
  it too. `postJson('/api/login', { email, password })` gives `{ token }`, then `withToken(token)`.
- Checks chain: `assertOk`, `assertCreated`, `assertNoContent`, `assertNotFound`,
  `assertUnauthorized`, `assertForbidden`, `assertUnprocessable`, `assertTooManyRequests`,
  `assertStatus(n)`, `assertInvalid(['title'])` or `({ title: 'required' })`, `assertValid`,
  `assertJson({ … })` (part), `assertExactJson`, `assertJsonPath('data.0.id', 1)`,
  `assertJsonCount(3)`, `assertHeader`, `assertCookie`. Read: `response.json<T>()`, `.status`.
- Auth: `app.actingAs(user)` (`{ abilities: ['posts:read'] }` for a token),
  `await app.assertAuthenticated(user)`, `await app.assertGuest()`.
- Database (await these): `assertDatabaseHas('posts', { title: 'Hi' })`, `assertDatabaseMissing`,
  `assertDatabaseCount('posts', 3)`, `assertDatabaseEmpty`, `assertModelExists(post)`,
  `assertModelMissing`. Factories work in tests; `await app.seed()` (or `app.seed('PostSeeder')`).
- Time: `app.travel('25 hours')`, `app.travelTo(date)`, `app.freezeTime()`, `app.travelBack()`.
  Time stands still after a travel. Timestamps, cache, sessions, tokens and the rate limiter follow
  it. In app code use `now()` from `marg/core` (not `new Date()`), so tests can move it.
- Logs: `Log.fake()`, then `Log.assertLogged('error', 'part of the message')`,
  `Log.assertNotLogged`, `Log.assertNothingLogged()`. Test output is quiet; set `LOG_LEVEL` to see
  logs. A failed check on a 500 shows the error the app logged.
- Settings: `APP_ENV=testing`, `CACHE_STORE=memory`, `SESSION_DRIVER=memory`, `BCRYPT_ROUNDS=4`.
  `.env.testing` (if there) is read instead of `.env`; real environment variables win.

## Frontend

React + TypeScript + Vite + Tailwind, in the same repo and `package.json` as the backend.

- Code in `resources/js/` (imports without `.js`), styles in `resources/css/app.css`. Its own
  `resources/js/tsconfig.json`: the backend's `tsconfig.json` never compiles these files.
- `marg dev`: open `http://localhost:3000` (`PORT`). Your routes reach Nest, Vite serves the
  frontend with hot reload. Cookies and CSRF work as in production. `/build/` is Vite's.
- Call the API with `api()` from `resources/js/lib/api.ts` (your code; fetch, axios or TanStack
  Query work too):

  ```ts
  const user = await api<User>('/api/user')
  await api('/api/login', { body: { email, password } }) // a body means POST
  // An error answer throws ApiError: error.status (422), error.body?.errors?.email
  ```

- Client-side routes work: a browser page request (`GET /dashboard`) that no route takes gets the
  app. Unknown `/api/...` paths stay JSON 404s.
- Deploy: `marg build` (backend to `dist/`, frontend to `public/build/`), then `marg start`. One
  server; hashed files are cached for a year.
- No frontend: delete `resources/`, `vite.config.ts` and the packages react, react-dom, vite,
  @vitejs/plugin-react, tailwindcss, @tailwindcss/vite, @types/react, @types/react-dom; drop
  `tsc --project resources/js` from the `check` script. `marg dev` then works like `marg serve`.
- Later: Vue, Svelte and Inertia starters.

## Your own commands

```ts
// src/console/PrunePosts.ts (make it: marg make:command PrunePosts)
import { argument, command, option } from 'marg/console'
import { now } from 'marg/core'
import { Post } from '../models/Post.js'

export default command('posts:prune', {
  description: 'Delete old drafts',
  arguments: { status: argument.string().default('draft') }, // marg posts:prune draft
  options: {
    days: option.number().default(30).short('d').description('keep this many days'),
    dryRun: option.boolean(), // --dry-run
  },
  async handle({ status, days, dryRun }, console) {
    const before = new Date(now().getTime() - days * 24 * 60 * 60 * 1000)
    const query = Post.query().where('status', status).where('createdAt', '<', before)
    if (dryRun) return console.info(`Would delete ${await query.count()} posts`)
    if (!(await console.confirm('Delete them?', true))) return 1 // the exit code
    console.success(`Deleted ${await query.delete()} posts`)
  },
})
```

- Run: `marg posts:prune --days=90` (or `-d 90`). Found automatically in `src/console/`: one
  `export default command(…)` per file, no list to add it to. `marg list` and
  `marg posts:prune --help` show it.
- Input is typed and checked: `argument.string() / number() / list()`, `option.string() /
  number() / boolean() / list()` (`--tag=a --tag=b`), with `.required()`, `.default(…)`,
  `.description(…)`, `.short('d')`. Without `required()` or `default()` a value may be
  `undefined`. Bad input (`--days=abc`, a missing required value) stops with a message and exit
  code 2, before the app starts.
- The app runs without HTTP: models, `DB`, `Config`, `Cache`, `Log` and policies work. Services:
  `inject: { posts: PostService }`, then `handle(input, console, { posts })` (constructor
  injection works).
- Output: `console.info`, `success`, `line`, `newLine`, `table(headers, rows)` (stdout);
  `console.warn`, `error` (stderr). Questions: `ask(question, { default })`, `secret`,
  `confirm(question, default)`, `choice(question, choices, default)`. With `-n`
  (`--no-interaction`) or no terminal they take the default.
- Exit code: what `handle` returns (nothing is 0); a thrown error prints its message and is 1.
- A name of a built-in command (`migrate`, `make:model`, …) is an error: pick another.
- Without `LOG_LEVEL` set, commands log from `info` up (no SQL lines).

## Rules

- Create files with `marg make:…` (see Commands): right folder, right shape.
- Routes live in route files, not in decorators. `[PostController, 'index']` is type-checked: a
  wrong method name is a TypeScript error.
- `Route.group({ prefix: '/admin', middleware: ['auth'] }, () => { … })` shares a prefix and
  middleware (`auth`, `guest`, or your classes) between routes. One route:
  `Route.get(…).middleware('auth')`.
- What a controller method returns is sent as JSON.
- Imports between app files use relative paths ending in `.js` (ESM), for example
  `'../src/http/controllers/PostController.js'`.
- Constructor injection needs no decorator: a plain class with constructor parameters just works
  (see "Services and constructor injection").
- The Nest way always works too: Nest modules (in `imports` in `bootstrap/app.ts`), guards, pipes,
  interceptors and decorators.
