# Research: is Kysely a good base for the Marg model layer?

> Date: 2026-12-05 · Status: **decided — we use Kysely** (2026-12-05). All design proposals and test-based proposals are decided too.
> Related: [DESIGN.md](../DESIGN.md) section 9 and section 19.

## Short answer

**Yes, Kysely is a good fit**, with two risks we can manage:

1. It is still version **0.x**, so breaking changes can happen.
2. Most of the work is done by **two people**.

We handle both by **hiding Kysely behind our own model layer**. Users never import Kysely directly.

---

## What Kysely is

- A **typed SQL query builder** for TypeScript. It turns code into SQL. It is "inspired by Knex".
- It is **not an ORM**. Its docs say it has **no relations**. That is fine: relations are exactly the part we build ourselves.

---

## The checklist

| Check                     | Result                   | Notes                                                                                                                                                                                                               |
| ------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typed names               | ✅ Strong                | Table and column names are checked by TypeScript. Needs strict mode and TS 5.4+ (5.9+ recommended for speed).                                                                                                       |
| SQLite, PostgreSQL, MySQL | ✅ Built in              | Also MSSQL and PGlite. SQLite uses the `better-sqlite3` driver. Node's built-in `node:sqlite` is only a community dialect.                                                                                          |
| Migrations                | ✅ Good base             | `up` and `down`, a tracking table, and a database lock so two servers never run migrations at the same time. Its schema builder is lower-level than Laravel's, so we wrap it (`table.id()`, `table.timestamps()`…). |
| Relations / eager loading | ⚠️ Not included          | We build them. Kysely gives helpers (`jsonArrayFrom`) to load relations in one query, but they need MySQL 8.0.14+ and **do not support MariaDB**.                                                                   |
| Transactions              | ✅ Good                  | Normal transactions, manual ("controlled") transactions and savepoints. Savepoints let us support nested transactions.                                                                                              |
| Safe raw SQL              | ✅ Good                  | The `sql` tag sends values as parameters. `sql.raw` is unsafe on purpose, so we must not expose it without a warning.                                                                                               |
| Plugins                   | ✅ Useful                | `CamelCasePlugin` maps `author_id` in the database to `authorId` in code, which matches our models.                                                                                                                 |
| Health                    | ✅ Active, ⚠️ small team | See below.                                                                                                                                                                                                          |
| Speed and size            | ✅ Light                 | **Zero dependencies.** 1.75 MB unpacked (all dialects and types). It is a thin layer over the database driver. We did not run our own speed test.                                                                   |

---

## Project health (checked 2026-12-05)

| Item             | Value                                                                              |
| ---------------- | ---------------------------------------------------------------------------------- |
| Latest stable    | 0.29.9 (2026-11-12). 0.30 is in beta.                                              |
| Release rhythm   | A release every 2–4 weeks. Fixes are also sent back to the older 0.28 line.        |
| Weekly downloads | ~33.7 million                                                                      |
| GitHub stars     | ~14,400                                                                            |
| Open issues      | 237                                                                                |
| Last push        | 2026-12-05 (today)                                                                 |
| Main maintainers | `koskimas` (733 commits) and `igalklebanov` (705 commits). The next person has 20. |
| License          | MIT                                                                                |
| Node             | 22 or later                                                                        |

**A strong signal:** MikroORM 7 (a big TypeScript ORM, March 2026) **replaced Knex with Kysely**. MikroORM builds the SQL itself and uses Kysely to run it. So building an ORM on Kysely is a proven path.

---

## Risks and how we handle them

| Risk                                                   | What we do                                                                                                                            |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| 0.x: breaking changes possible                         | Pin the version. Users only use Marg's API, so a Kysely change touches our code only, not theirs.                                     |
| Two main maintainers                                   | It is widely used (MikroORM, very high downloads) and MIT, so we could fork it if needed. Our wrapper keeps a future switch possible. |
| Type checking can be slow with very big schemas        | Not documented. We test it early with a large fake schema.                                                                            |
| SQLite can't change tables much (`ALTER TABLE` limits) | Not covered in Kysely's docs. Laravel solves this by rebuilding the table. We need the same for `table.change()` on SQLite.           |
| MariaDB and the JSON relation helpers                  | Load relations with separate queries (see proposal 2). Then MariaDB works too.                                                        |

---

## Design decisions (all decided 2026-12-05)

These came out of the research.

1. ✅ **Users never import Kysely.** Our models, `DB` facade and migrations wrap it. Power users get a way out: `DB.kysely()` returns the raw Kysely instance (principle: "there is always a way out").
2. ✅ **Eager loading works like Laravel:** one extra query per relation (`select * from users where id in (...)`). It is simple, the same on every database and MariaDB-safe. One-query JSON loading can be added later for PostgreSQL.
3. ✅ **Decided (2026-12-05): types come from the database via `marg db:types`.**
   `marg migrate` only creates tables. A separate `marg db:types` reads the database and writes `database/types.ts` (committed to git). `marg dev` runs it after migrations. Models have no field list:

   ```ts
   export class Post extends Model<'posts'> {}

   Post.query().where('published', true) // ✅ checked by TypeScript
   Post.query().where('publishd', true)  // ❌ editor error
   ```

   (An earlier idea, types from `declare` fields on the model, was dropped: fields could drift from the real table.)
4. ✅ **Transactions follow the request automatically.** Using `AsyncLocalStorage`, everything inside `DB.transaction(async () => { ... })` uses the same transaction, with no need to pass `trx` around:

   ```ts
   await DB.transaction(async () => {
     const post = await Post.create({ title: 'Hello' })
     await post.tags().attach([1, 2])
   })
   ```
5. ✅ **`CamelCasePlugin` is on by default:** snake_case in the database, camelCase in TypeScript.

---

## Test results (2026-12-05)

The test scripts are in [`spikes/kysely/`](../../spikes/kysely/README.md).
Setup: Kysely 0.29.9, TypeScript 7.0.2 (the new native compiler) and 5.9.3, better-sqlite3 13.2.0 (it ships its own SQLite **3.54.1**), Node 26, a 12-core laptop.

### Test 1: type-check speed with big schemas

Each case has a fake database and a mix of query shapes (select, join, insert, update, `jsonArrayFrom` relation, and a model-style wrapper). The time is a **full-project type check**.

| Tables × columns | Queries | TS 7  | TS 5.9 |
| ---------------- | ------- | ----- | ------ |
| 20 × 15          | 120     | 0.4 s | 2.4 s  |
| 100 × 20         | 300     | 1.6 s | 5.8 s  |
| 300 × 25         | 600     | 4.4 s | 20.4 s |
| 1000 × 30        | 1200    | 68 s  | 514 s  |

- **Typos were caught in every case:** wrong table, wrong column and wrong value type.
- No "type is excessively deep" errors, even with 8 joins in one query.
- **Up to ~300 tables, the speed is fine.** At 1,000 tables it gets slow, especially on TS 5.9.

**Which query shape is slow?** (1000 tables × 30 columns, 300 queries of one shape, TS 7)

| Shape                                                       | Time      | Extra time over schema only |
| ----------------------------------------------------------- | --------- | --------------------------- |
| Schema only                                                 | 1.6 s     | —                           |
| **Model-style wrapper** (`model('t1').where('col_0', 'x')`) | **1.6 s** | **≈ 0**                     |
| Insert                                                      | 2.1 s     | 0.4 s                       |
| Update                                                      | 9.4 s     | 7.7 s                       |
| Select + where                                              | 9.7 s     | 8.0 s                       |
| `jsonArrayFrom` relation                                    | 28.7 s    | 27 s                        |
| Join                                                        | 57.0 s    | 55 s                        |

**What this means:** raw Kysely queries get slow on huge schemas, because each one works with the list of _all_ tables. A model API that only knows **its own table** costs almost nothing. That matches our design: users write `Post.query()`, not raw Kysely.

### Test 2: changing tables on SQLite

| Change                                      | Result                                                                      |
| ------------------------------------------- | --------------------------------------------------------------------------- |
| Add a nullable column                       | ✅                                                                          |
| Add a NOT NULL column **with** a default    | ✅                                                                          |
| Add a column with a foreign key             | ✅                                                                          |
| Rename a column                             | ✅                                                                          |
| Drop a plain column                         | ✅                                                                          |
| Drop a foreign key column                   | ✅                                                                          |
| Make a column NOT NULL / nullable           | ✅ (new in recent SQLite; "NOT NULL" correctly fails if empty values exist) |
| Rename a table                              | ✅                                                                          |
| Add / drop an index                         | ✅                                                                          |
| Add a NOT NULL column **without** a default | ❌ "Cannot add a NOT NULL column with default value NULL"                   |
| Add a UNIQUE column                         | ❌ "Cannot add a UNIQUE column"                                             |
| Drop an **indexed** column                  | ❌ the index still points to it                                             |
| Drop a UNIQUE column                        | ❌                                                                          |
| Change a column's type                      | ❌ not supported by SQLite                                                  |
| Change a column's default                   | ❌ not supported by SQLite                                                  |
| Add a foreign key to an existing column     | ❌ not supported by SQLite                                                  |
| Drop a unique constraint                    | ❌ not supported by SQLite                                                  |

**The fix works:** a **table rebuild** (create a new table → copy the data → drop the old one → rename) changed a column's type and nullability and dropped an indexed column. The data was kept, and the foreign key check was clean. This is what Laravel does on SQLite.

Note: better-sqlite3 ships its own SQLite, so these results do not depend on the user's operating system.

---

## Decisions from the tests (all decided 2026-12-05)

1. ✅ **The model layer keeps its types per table.** Inside, Marg uses Kysely without the big all-tables type, and our own `Model<'posts'>` types do the checking. Test 1 shows this stays fast even at 1,000 tables. `DB.kysely()` (the way out) stays fully typed. It is slower on huge schemas, but that is fine for occasional use.
2. ✅ **On SQLite, Marg fixes the failing changes for you:**
   - Drop an indexed column: drop the index first, then the column.
   - Add a UNIQUE column: add the column, then add a unique index.
   - Change a type or default, add a foreign key, or drop a unique constraint: **rebuild the table automatically**, inside a transaction.
   - Add a NOT NULL column without a default: show a clear error that says "add a default or make it nullable" (Laravel fails here too).
3. ✅ **TypeScript 7 is the recommended version** for Marg apps. It was 4–8× faster in every test. TS 5.9 still works.

---

## Sources

- Kysely docs: [intro](https://kysely.dev/docs/intro), [getting started](https://kysely.dev/docs/getting-started), [dialects](https://kysely.dev/docs/dialects), [migrations](https://kysely.dev/docs/migrations), [relations](https://kysely.dev/docs/recipes/relations), [raw SQL](https://kysely.dev/docs/recipes/raw-sql), [transactions](https://kysely.dev/docs/category/transactions), [generating types](https://kysely.dev/docs/generating-types), [plugins](https://kysely.dev/docs/plugins)
- [Kysely releases on GitHub](https://github.com/kysely-org/kysely/releases)
- [MikroORM 7 release](https://mikro-orm.io/blog/mikro-orm-7-released) and [upgrade guide v6 → v7](https://mikro-orm.io/docs/upgrading-v6-to-v7)
- npm registry and GitHub API (versions, downloads, contributors), checked 2026-12-05
