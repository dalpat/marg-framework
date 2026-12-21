import { sql } from 'kysely'
import { afterEach, describe, expect, test } from 'vitest'
import { MigrationError } from '../src/db/errors.js'
import { migration } from '../src/db/migration.js'
import type { AnyKysely } from '../src/db/schema.js'
import type { ConnectionSettings } from '../src/db/settings.js'
import { migrator, openEmptyDatabase, testDatabases } from './db-helpers.js'

const createUsers = migration({
  up: (schema) =>
    schema.create('users', (table) => {
      table.id()
      table.string('name')
      table.string('email').unique()
      table.timestamps()
    }),
  down: (schema) => schema.drop('users'),
})

const createPosts = migration({
  up: (schema) =>
    schema.create('posts', (table) => {
      table.id()
      table.foreignId('user_id').constrained().cascadeOnDelete()
      table.foreignId('reviewer_id').nullable()
      table.string('title', 100)
      table.integer('views').default(0).index()
      table.string('slug').nullable().unique()
    }),
  down: (schema) => schema.drop('posts'),
})

const createTags = migration({
  up: (schema) => schema.create('tags', (table) => table.id()),
  down: (schema) => schema.drop('tags'),
})

for (const database of testDatabases()) {
  describe(`on ${database.driver}`, () => {
    let db: AnyKysely | undefined

    afterEach(async () => {
      await db?.destroy()
      db = undefined
    })

    async function open() {
      const opened = await openEmptyDatabase(database)
      db = opened.db
      return opened
    }

    const tables = async (kysely: AnyKysely) =>
      (await kysely.introspection.getTables())
        .filter((table) => !table.isView)
        .map((table) => table.name)
        .sort()

    test('migrate runs pending migrations as one batch; status shows them', async () => {
      const { db, settings } = await open()
      const first = migrator(db, settings, {
        '2026_01_01_000000_create_users_table': createUsers,
        '2026_01_01_000001_create_posts_table': createPosts,
      })
      const reported: string[] = []
      expect(await first.migrate((name) => reported.push(name))).toEqual([
        '2026_01_01_000000_create_users_table',
        '2026_01_01_000001_create_posts_table',
      ])
      expect(reported).toHaveLength(2)
      expect(await first.migrate()).toEqual([])

      const second = migrator(db, settings, {
        '2026_01_01_000000_create_users_table': createUsers,
        '2026_01_01_000001_create_posts_table': createPosts,
        '2026_01_02_000000_create_tags_table': createTags,
      })
      expect(await second.migrate()).toEqual(['2026_01_02_000000_create_tags_table'])
      expect(await second.status()).toEqual([
        { name: '2026_01_01_000000_create_users_table', batch: 1, fileMissing: false },
        { name: '2026_01_01_000001_create_posts_table', batch: 1, fileMissing: false },
        { name: '2026_01_02_000000_create_tags_table', batch: 2, fileMissing: false },
      ])
      expect(await tables(db)).toEqual(['migrations', 'posts', 'tags', 'users'])
    })

    test('rollback undoes the last batch; --step undoes the last N migrations', async () => {
      const { db, settings } = await open()
      const all = {
        '2026_01_01_000000_create_users_table': createUsers,
        '2026_01_01_000001_create_posts_table': createPosts,
        '2026_01_02_000000_create_tags_table': createTags,
      }
      await migrator(db, settings, {
        '2026_01_01_000000_create_users_table': createUsers,
        '2026_01_01_000001_create_posts_table': createPosts,
      }).migrate()
      const both = migrator(db, settings, all)
      await both.migrate()

      expect(await both.rollback()).toEqual(['2026_01_02_000000_create_tags_table'])
      expect(await tables(db)).toEqual(['migrations', 'posts', 'users'])

      await both.migrate()
      expect(await both.rollback({ steps: 2 })).toEqual([
        '2026_01_02_000000_create_tags_table',
        '2026_01_01_000001_create_posts_table',
      ])
      expect((await both.status()).map((status) => status.batch)).toEqual([1, undefined, undefined])
      expect(await both.rollback()).toEqual(['2026_01_01_000000_create_users_table'])
      expect(await both.rollback()).toEqual([])
      expect(await tables(db)).toEqual(['migrations'])
    })

    test('dropAllTables (migrate:fresh) drops every table, also with foreign keys between them', async () => {
      const { db, settings } = await open()
      const all = migrator(db, settings, {
        '2026_01_01_000000_create_users_table': createUsers,
        '2026_01_01_000001_create_posts_table': createPosts,
      })
      await all.migrate()

      expect((await all.dropAllTables()).sort()).toEqual(['migrations', 'posts', 'users'])
      expect(await tables(db)).toEqual([])
      expect(await all.migrate()).toHaveLength(2)
    })

    test('a migration that fails is undone; the ones before it stay', async () => {
      const { db, settings } = await open()
      const failing = migration({
        up: async (schema) => {
          await schema.create('half_done', (table) => table.id())
          throw new Error('Something went wrong in the middle')
        },
        down: () => {},
      })
      const run = migrator(db, settings, {
        '2026_01_01_000000_create_users_table': createUsers,
        '2026_01_01_000001_failing': failing,
      })

      await expect(run.migrate()).rejects.toThrow('Something went wrong in the middle')
      const ran = (await run.status()).map((status) => [status.name, status.batch])
      expect(ran).toEqual([
        ['2026_01_01_000000_create_users_table', 1],
        ['2026_01_01_000001_failing', undefined],
      ])
      // MySQL and MariaDB commit each table change at once, so only they keep `half_done`.
      expect(await tables(db)).toEqual(
        database.driver === 'mysql'
          ? ['half_done', 'migrations', 'users']
          : ['migrations', 'users'],
      )
    })

    test('table.uuid(): a native uuid on PostgreSQL, char(36) on MySQL, text on SQLite', async () => {
      const { db, settings } = await open()
      await migrator(db, settings, {
        '2026_01_01_000000_create_things': migration({
          up: (schema) =>
            schema.create('things', (table) => {
              table.id()
              table.uuid('uuid').unique()
            }),
          down: () => {},
        }),
      }).migrate()
      const column = (await db.introspection.getTables())
        .find((table) => table.name === 'things')
        ?.columns.find((one) => one.name === 'uuid')
      expect(column?.dataType.toLowerCase()).toBe(
        { pgsql: 'uuid', mysql: 'char', sqlite: 'text' }[database.driver as 'pgsql'],
      )
    })

    test('a schema method that does not exist names the migration file', async () => {
      const { db, settings } = await open()
      const run = migrator(db, settings, {
        '2026_01_01_000000_create_things': migration({
          up: (schema) =>
            schema.create('things', (table) => {
              ;(table as unknown as { nope(name: string): void }).nope('x')
            }),
          down: () => {},
        }),
      })
      const error = await run.migrate().catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(MigrationError)
      expect((error as Error).message).toContain('2026_01_01_000000_create_things')
      expect((error as Error).message).toContain('table.nope is not a function')
    })

    test('table changes keep the data, on every database (SQLite rebuilds the table)', async () => {
      const { db, settings } = await open()
      const changePosts = migration({
        up: (schema) =>
          schema.table('posts', (table) => {
            table.text('title').nullable().change() // SQLite: rebuild
            table.dropColumn('views') // indexed: SQLite drops the index first
            table.string('code').nullable().unique() // SQLite: column + unique index
            table.dropUnique(['slug'])
            table.foreignId('editor_id').nullable().constrained('users').nullOnDelete()
            table.foreign('reviewer_id').references('id').on('users') // existing column
          }),
        down: () => {},
      })
      const all = migrator(db, settings, {
        '2026_01_01_000000_create_users_table': createUsers,
        '2026_01_01_000001_create_posts_table': createPosts,
      })
      await all.migrate()
      await db.insertInto('users').values({ name: 'Asha', email: 'asha@example.com' }).execute()
      await db
        .insertInto('posts')
        .values([
          { user_id: 1, title: 'Hello', views: 3, slug: 'hello' },
          { user_id: 1, title: 'World', views: 5, slug: 'world' },
        ])
        .execute()

      await migrator(db, settings, {
        '2026_01_01_000000_create_users_table': createUsers,
        '2026_01_01_000001_create_posts_table': createPosts,
        '2026_01_02_000000_change_posts_table': changePosts,
      }).migrate()

      const posts = await db
        .selectFrom('posts')
        .select(['id', 'user_id', 'title', 'slug', 'code', 'editor_id', 'reviewer_id'])
        .orderBy('id')
        .execute()
      expect(posts).toEqual([
        {
          id: 1,
          user_id: 1,
          title: 'Hello',
          slug: 'hello',
          code: null,
          editor_id: null,
          reviewer_id: null,
        },
        {
          id: 2,
          user_id: 1,
          title: 'World',
          slug: 'world',
          code: null,
          editor_id: null,
          reviewer_id: null,
        },
      ])
      const columns = (await db.introspection.getTables())
        .find((table) => table.name === 'posts')
        ?.columns.map((column) => column.name)
      expect(columns).not.toContain('views')

      // title is nullable and longer now; slug is no longer unique; code is.
      await db.insertInto('posts').values({ user_id: 1, title: null, slug: 'hello' }).execute()
      await db.updateTable('posts').set({ code: 'A' }).where('id', '=', 1).execute()
      await expect(
        db.updateTable('posts').set({ code: 'A' }).where('id', '=', 2).execute(),
      ).rejects.toThrow()
      // The new foreign key works, and the old one still deletes a user's posts.
      await expect(
        db.updateTable('posts').set({ reviewer_id: 99 }).where('id', '=', 1).execute(),
      ).rejects.toThrow()
      await db.deleteFrom('users').execute()
      expect(await db.selectFrom('posts').selectAll().execute()).toEqual([])
    })

    test('dropForeign drops a foreign key', async () => {
      const { db, settings } = await open()
      const dropForeign = migration({
        up: (schema) => schema.table('posts', (table) => table.dropForeign(['user_id'])),
        down: () => {},
      })
      await migrator(db, settings, {
        '2026_01_01_000000_create_users_table': createUsers,
        '2026_01_01_000001_create_posts_table': createPosts,
        '2026_01_02_000000_drop_foreign': dropForeign,
      }).migrate()

      await db.insertInto('posts').values({ user_id: 42, title: 'No user' }).execute()
      expect(await db.selectFrom('posts').select('user_id').execute()).toEqual([{ user_id: 42 }])
    })

    if (database.driver === 'sqlite') {
      sqliteOnlyTests(open)
    }
  })
}

function sqliteOnlyTests(open: () => Promise<{ db: AnyKysely; settings: ConnectionSettings }>) {
  test('SQLite: a NOT NULL column without a default is a clear error', async () => {
    const { db, settings } = await open()
    const addSummary = migration({
      up: (schema) => schema.table('users', (table) => table.text('summary')),
      down: () => {},
    })
    const run = migrator(db, settings, {
      '2026_01_01_000000_create_users_table': createUsers,
      '2026_01_02_000000_add_summary': addSummary,
    })

    const migrating = run.migrate()
    await expect(migrating).rejects.toThrow(MigrationError)
    await expect(migrating).rejects.toThrow(
      "Cannot add the column 'summary' to 'users': it is NOT NULL and has no default, so the " +
        'rows already in the table would have no value. Add a default ' +
        "(table.string('summary').default('…')) or make it nullable (.nullable()).",
    )
  })

  test('SQLite: rebuilding a table keeps its foreign keys, and rebuilding the parent keeps the children', async () => {
    const { db, settings } = await open()
    const changeUsers = migration({
      up: (schema) => schema.table('users', (table) => table.text('name').change()),
      down: () => {},
    })
    const changePosts = migration({
      up: (schema) => schema.table('posts', (table) => table.text('title').change()),
      down: () => {},
    })
    await migrator(db, settings, {
      '2026_01_01_000000_create_users_table': createUsers,
      '2026_01_01_000001_create_posts_table': createPosts,
    }).migrate()
    await db.insertInto('users').values({ name: 'Asha', email: 'asha@example.com' }).execute()
    await db.insertInto('posts').values({ user_id: 1, title: 'Hello' }).execute()

    await migrator(db, settings, {
      '2026_01_01_000000_create_users_table': createUsers,
      '2026_01_01_000001_create_posts_table': createPosts,
      '2026_01_02_000000_change_users': changeUsers,
      '2026_01_02_000001_change_posts': changePosts,
    }).migrate()

    // Rebuilding `users` (the parent, ON DELETE CASCADE) did not delete the post.
    expect(await db.selectFrom('posts').select(['user_id', 'title']).execute()).toEqual([
      { user_id: 1, title: 'Hello' },
    ])
    const { rows: foreignKeys } = await sql<{
      table: string
      from: string
      on_delete: string
    }>`select "table", "from", on_delete from pragma_foreign_key_list('posts')`.execute(db)
    expect(foreignKeys).toEqual([{ table: 'users', from: 'user_id', on_delete: 'CASCADE' }])
    const { rows: indexes } = await sql<{
      name: string
    }>`select name from sqlite_master where type = 'index' and tbl_name in ('users', 'posts') order by name`.execute(
      db,
    )
    expect(indexes.map((index) => index.name)).toEqual([
      'posts_slug_unique',
      'posts_views_index',
      'users_email_unique',
    ])
    const { rows: types } = await sql<{
      type: string
    }>`select type from pragma_table_info('users') where name = 'name'`.execute(db)
    expect(types).toEqual([{ type: 'TEXT' }])
    // Foreign keys are on again after the migrations.
    expect((await sql<{ foreign_keys: number }>`pragma foreign_keys`.execute(db)).rows).toEqual([
      { foreign_keys: 1 },
    ])
  })

  test('SQLite: dropping a UNIQUE constraint (not an index) rebuilds the table', async () => {
    const { db, settings } = await open()
    await sql`create table tags (id integer primary key autoincrement, name text unique)`.execute(
      db,
    )
    await sql`insert into tags (name) values ('a')`.execute(db)
    const dropUnique = migration({
      up: (schema) => schema.table('tags', (table) => table.dropUnique(['name'])),
      down: () => {},
    })

    await migrator(db, settings, { '2026_01_01_000000_drop_unique': dropUnique }).migrate()

    await sql`insert into tags (name) values ('a')`.execute(db)
    expect((await sql`select name from tags`.execute(db)).rows).toEqual([
      { name: 'a' },
      { name: 'a' },
    ])
  })

  test('SQLite: a change that breaks a foreign key is undone', async () => {
    const { db, settings } = await open()
    const dropUsers = migration({
      up: (schema) => schema.drop('users'),
      down: () => {},
    })
    await migrator(db, settings, {
      '2026_01_01_000000_create_users_table': createUsers,
      '2026_01_01_000001_create_posts_table': createPosts,
    }).migrate()
    await db.insertInto('users').values({ name: 'Asha', email: 'asha@example.com' }).execute()
    await db.insertInto('posts').values({ user_id: 1, title: 'Hello' }).execute()

    await expect(
      migrator(db, settings, {
        '2026_01_01_000000_create_users_table': createUsers,
        '2026_01_01_000001_create_posts_table': createPosts,
        '2026_01_02_000000_drop_users': dropUsers,
      }).migrate(),
    ).rejects.toThrow('foreign key check')
    expect(await db.selectFrom('users').select('name').execute()).toEqual([{ name: 'Asha' }])
  })
}
