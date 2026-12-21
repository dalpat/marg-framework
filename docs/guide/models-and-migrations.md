# Models and migrations

SQLite by default (no server). PostgreSQL, MySQL and MariaDB work too.

## Migrations

```bash
marg make:migration create_posts_table     # or: marg make:model Post -m
```

```ts
// database/migrations/2026_12_11_120000_create_posts_table.ts
import { migration } from 'marg/db'

export default migration({
  up: (schema) =>
    schema.create('posts', (table) => {
      table.id()
      table.foreignId('user_id').constrained().cascadeOnDelete()
      table.string('title')
      table.text('body').nullable()
      table.boolean('published').default(false)
      table.timestamps()
    }),

  down: (schema) => schema.drop('posts'),
})
```

```bash
marg migrate               # run new migrations
marg migrate:status        # what ran
marg migrate:rollback      # undo the last batch (--step=2: the last 2)
marg migrate:fresh --seed  # drop everything, migrate, seed (deletes all data)
```

- Columns: `id`, `string`, `text`, `integer`, `bigInteger`, `boolean`, `decimal`, `date`,
  `dateTime`, `timestamp`, `json`, `uuid` (`uuid` on PostgreSQL, `char(36)` on MySQL, text on
  SQLite; a string in TypeScript), `foreignId`, `timestamps()` and more.
- A method that does not exist (`table.uuidd()`) stops `marg migrate` with an error that names
  the migration file.
- Modifiers: `.nullable()`, `.default(…)`, `.unique()`, `.index()`.
- Change a table: `schema.table('posts', (table) => { … })`.
- SQLite rebuilds a table for some changes (a column's type, a foreign key). Its indexes,
  foreign keys and triggers come along. A table made with raw SQL that has a `CHECK`, `COLLATE`,
  `STRICT` or `WITHOUT ROWID` is refused with a clear error instead of losing them.

## Types come from the migrations

`database/types.ts` is built from the migration files. No database needed.

- `marg dev` and `marg serve` rewrite it when a migration changes. Else: `marg db:types`.
- Commit it. In CI: `marg db:types --check` (`marg build` runs the same check).

## Models

```ts
// src/models/Post.ts
import { Model, type Query } from 'marg/orm'
import { User } from './User.js'

export class Post extends Model<'posts'> {
  user() {
    return this.belongsTo(User) // posts.user_id → users.id
  }

  scopePublished(query: Query<Post>) {
    return query.where('published', true) // Post.query().published()
  }
}
```

- No field list: fields come from `database/types.ts`. Code is camelCase (`post.userId`),
  the database is snake_case (`user_id`).
- The table is the plural of the class: `Post` → `posts`.
- Casts are automatic: booleans, dates (`Date`), JSON, decimals (exact text).
- Dates are stored as the wall time of `APP_TIMEZONE` (default `UTC`, like Laravel):
  `2026-12-10 09:30:00`, the same text on every database, whatever time zone the server has.
- A change inside a JSON value (`post.meta.theme = 'dark'`) is saved by `save()`.
- `static override hidden = ['password']` leaves fields out of JSON.
- `static override routeKey = 'slug'`: route model binding looks the model up by this column
  (`/posts/hello-world` for `show(post: Post)`), and `route('posts.show', { post })` puts it in
  the URL. Default: `id`. Like Laravel's `getRouteKeyName()`. A column the table does not have
  is an error on the first request that names the columns it has. See
  [Route model binding](routing-and-controllers.md#route-model-binding).

## Query

```ts
const posts = await Post.query().where('published', true).with('user').latest().take(10).get()
const post = await Post.findOrFail(id) // missing: 404
const maybe = await Post.find(id) // or null
const page = await Post.query().paginate(15) // reads ?page=
return page.map((post) => ({ id: post.id, title: post.title })) // keeps lastPage, links, URLs
```

Also: `all`, `first`, `firstWhere`, `orWhere`, `whereIn`, `whereNull`, `orderBy`, `count`,
`exists`, and on a query `update({ … })` and `delete()`.

Conditions are checked, so a mistake never widens a query (or a delete):

- `undefined` is an error: `where({ id: maybeId })`, `where('id', undefined)`,
  `whereIn('id', [undefined])`. Use `null` for `IS NULL`. `find(undefined)` gives `null`.
- An id that is not a whole number (`Number('abc')`, `1.5`, too big) finds nothing, with no
  query, on every database. So `findOrFail(Number(id))` on `/posts/abc` is a 404.
- `where({})` is an error (it would match every row). To mean every row, leave `where` out.
- Values must be plain: text, a number, a boolean, a `Date` or `null`. An object or array (say,
  from an unchecked request body) is an error, except for a JSON column. Writes too.

## Relations: load them with `with`

`belongsTo`, `hasOne`, `hasMany`, `belongsToMany` (`attach`, `detach`, `sync`).

```ts
const posts = await Post.query().with('user', 'comments.user').get()
await post.load('tags')
```

**No lazy loading.** Reading a relation you did not load is a TypeScript error (and a clear
error at run time). Marg never runs a hidden query.

## Create, update, delete

```ts
const post = await Post.create({ title: 'Hello', userId: user.id })
post.title = 'New title'
await post.save() // only what changed
await post.update({ published: true })
await post.delete()
```

Only pass validated input (`request.validated()`), never the raw body. There are no
`fillable` lists.

## Transactions

```ts
import { DB } from 'marg/db'

await DB.transaction(async () => {
  const post = await Post.create({ title: 'Hello', userId: 1 })
  await post.tags().attach([1, 2])
}) // anything throws: everything is undone
```

## Factories and seeders

```bash
marg make:factory PostFactory
marg make:seeder PostSeeder
marg db:seed                    # runs database/seeders/DatabaseSeeder
```

```ts
await User.factory().count(10).create()
```

A required foreign key (like `user_id` on `posts`) needs a value too. Give it another factory:
Marg creates that model first and uses its id.

```ts
// database/factories/PostFactory.ts
export default factory(Post, (fake) => ({
  title: fake.lorem.sentence(),
  userId: User.factory(), // a new user for each post
}))

await Post.factory().count(3).create({ userId: asha.id }) // or an existing user
```

## Raw SQL: the way out

`DB.kysely()` is [Kysely](https://kysely.dev), typed from `database/types.ts`.

## Switch the database

```bash
# .env
DB_CONNECTION=pgsql
DATABASE_URL=postgres://user:password@127.0.0.1:5432/my_app   # or DB_HOST, DB_PORT, …
```

Then `marg migrate`. For TLS, add `?sslmode=require` (or `verify-full`) to `DATABASE_URL`, or set
`DB_SSLMODE` (see [Deployment](deployment.md#database-over-tls)).

Next: [Auth and policies](auth-and-policies.md)
