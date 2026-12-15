/**
 * Safety of the data layer (review 2026-12-11, section 1), on every test database: SQLite always,
 * PostgreSQL and MySQL when their URLs are set (db-helpers.ts). Plain values only in conditions
 * and writes, `undefined` never widens a query, transactions always give their connection back,
 * dates are stored the same everywhere, nested JSON changes are saved, and SQLite table rebuilds
 * lose nothing. The models are the ones of fixtures/models-app.
 */
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  DummyDriver,
  Kysely,
  MysqlAdapter,
  MysqlIntrospector,
  MysqlQueryCompiler,
  type QueryResult,
  sql,
} from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { appCodeToken } from '../src/core/app-code.js'
import { type FacadeRoot, startFacadeRoot, stopFacadeRoot } from '../src/core/facade.js'
import { readColumns } from '../src/db/columns.js'
import { checkConnection, createDatabase, openDatabase } from '../src/db/connect.js'
import { DatabaseConfigError, MigrationError } from '../src/db/errors.js'
import { DatabaseManager, DB } from '../src/db/manager.js'
import { migration } from '../src/db/migration.js'
import { findMigrationFiles, Migrator } from '../src/db/migrator.js'
import type { AnyKysely } from '../src/db/schema.js'
import type { ConnectionSettings } from '../src/db/settings.js'
import { parseWallTime, timeZoneProblem, wallDate, wallTime } from '../src/db/time-zone.js'
import { Model, ModelError } from '../src/orm/index.js'
import { readValue } from '../src/orm/table-info.js'
import { migrator, settingsFor, type TestDatabase, testDatabases } from './db-helpers.js'
import { Post } from './fixtures/models-app/src/models/Post.js'
import { Tag } from './fixtures/models-app/src/models/Tag.js'
import { User } from './fixtures/models-app/src/models/User.js'

const fixture = join(import.meta.dirname, 'fixtures/models-app')

/** The pivot table as a model: it has no `id` column. */
class PostTag extends Model<'post_tag'> {
  static override table = 'post_tag'
  static override timestamps = false
}

/** Fails when `promise` takes longer than `ms` (a hang shows as a clear failure, not a timeout). */
async function settles<Result>(promise: Promise<Result>, ms = 5_000): Promise<Result> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`still waiting after ${ms} ms (a hang)`)), ms)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function openSafetyDatabase(database: TestDatabase) {
  let url = database.url
  let admin: AnyKysely | undefined
  let name: string | undefined
  if (database.driver !== 'sqlite') {
    name = `marg_safety_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
    const serverUrl = new URL(database.url)
    serverUrl.pathname = `/${name}`
    url = serverUrl.toString()
    await createDatabase(settingsFor(url), import.meta.dirname)
    admin = await openDatabase(settingsFor(database.url), import.meta.dirname)
  }
  const settings = settingsFor(url)
  const db = await openDatabase(settings, import.meta.dirname)
  await checkConnection(db)
  return {
    settings,
    db,
    async drop() {
      await db.destroy()
      if (admin !== undefined && name !== undefined) {
        await sql`drop database if exists ${sql.id(name)}`.execute(admin)
        await admin.destroy()
      }
    },
  }
}

for (const database of testDatabases()) {
  describe(`data safety on ${database.driver}`, () => {
    let opened: Awaited<ReturnType<typeof openSafetyDatabase>>
    let facades: FacadeRoot
    let manager: DatabaseManager

    beforeAll(async () => {
      opened = await openSafetyDatabase(database)
      facades = startFacadeRoot()
      facades.bind(appCodeToken, { directory: fixture, extension: '.ts' })
      manager = DatabaseManager.using(opened.settings, opened.db)
      facades.bind(DatabaseManager, manager)
      await new Migrator(
        opened.db,
        opened.settings,
        findMigrationFiles({ directory: fixture, extension: '.ts' }),
      ).migrate()
      // An extra pivot column, for attach() values.
      await migrator(opened.db, opened.settings, {
        add_featured_to_post_tag: migration({
          up: (schema) =>
            schema.table('post_tag', (table) => {
              table.boolean('is_featured').default(false)
              table.dateTime('linked_at').nullable()
            }),
          down: () => {},
        }),
      }).migrate()
      manager = DatabaseManager.using(opened.settings, opened.db)
      facades.bind(DatabaseManager, manager)
    })

    afterAll(async () => {
      stopFacadeRoot(facades)
      await opened?.drop()
    })

    beforeEach(async () => {
      const db = DB.kysely() as unknown as AnyKysely
      for (const table of ['post_tag', 'comments', 'profiles', 'posts', 'tags', 'users']) {
        await db.deleteFrom(table).execute()
      }
    })

    const newUser = (name = 'Asha') =>
      User.create({ name, email: `${name.toLowerCase()}@example.com`, password: 'secret' })

    test('#1 conditions and writes take plain values only: an object is an error, never SQL', async () => {
      const asha = await newUser()
      await newUser('Ravi')
      // The classic MySQL login bypass: `{ "email": 1 }` became `email = \`email\` = 1` (always true).
      const forged = { email: 1 } as never
      await expect(User.where('email', forged).first()).rejects.toThrow(ModelError)
      await expect(User.firstWhere('email', forged)).rejects.toThrow(
        "The value for 'email' must be a plain value (text, a number, a boolean, a Date or null), got an object.",
      )
      await expect(User.where({ email: forged }).first()).rejects.toThrow(ModelError)
      await expect(User.where('email', ['a', 'b'] as never).first()).rejects.toThrow(ModelError)
      await expect(User.whereIn('id', [{ id: 1 }] as never).get()).rejects.toThrow(ModelError)
      await expect(User.find({ id: 1 } as never)).rejects.toThrow(ModelError)
      // Writes too: an object for a column that is not JSON.
      await expect(Post.create({ title: { $gt: '' } as never, userId: asha.id })).rejects.toThrow(
        "The value for 'title' must be a plain value",
      )
      await expect(asha.update({ name: ['x'] as never })).rejects.toThrow(ModelError)
      await expect(User.query().update({ name: { a: 1 } as never })).rejects.toThrow(ModelError)
      expect((await User.findOrFail(asha.id)).name).toBe('Asha')
      // JSON columns take objects and arrays.
      const post = await Post.create({ title: 'ok', userId: asha.id, meta: { a: [1, 2] } })
      expect((await Post.findOrFail(post.id)).meta).toEqual({ a: [1, 2] })

      // The way out (DB.kysely()) on MySQL sends an object as text, never as `key = value` SQL.
      const raw = await DB.kysely()
        .selectFrom('users')
        .select('email')
        .where('email', '=', forged)
        .executeTakeFirst()
        .catch(() => undefined) // SQLite's driver refuses objects
      expect(raw).toBeUndefined()
    })

    test('#2 undefined in a condition is an error: it never widens a query, update or delete', async () => {
      const user = await newUser()
      await Post.create({ title: 'A', userId: user.id })
      await Post.create({ title: 'B', userId: user.id })
      const maybeId = undefined as unknown as number

      // The mistake is found where it is made: where() throws at once.
      expect(() => Post.where({ id: maybeId })).toThrow(
        "where({ id: undefined }): the value of 'id' is undefined.",
      )
      expect(() => Post.where('id', maybeId)).toThrow(ModelError)
      expect(() => Post.query().where('id', '=', maybeId)).toThrow(ModelError)
      expect(() => Post.query().where({ title: 'A', id: maybeId })).toThrow(ModelError)
      expect(() => Post.query().orWhere({ id: maybeId })).toThrow(ModelError)
      expect(() => Post.whereIn('id', [maybeId])).toThrow(ModelError)
      expect(() => Post.query().where((query) => query.where({ id: maybeId }))).toThrow(ModelError)
      // An empty object has no condition at all: an error too, not "every row".
      expect(() => Post.where({})).toThrow(
        'where({}) has no conditions, so it would match every row.',
      )
      expect(await Post.count()).toBe(2)
      expect(await Post.query().where('votes', 9).count()).toBe(0)

      // find(undefined) finds nothing, as before; null still means IS NULL.
      expect(await Post.find(maybeId)).toBeNull()
      expect(await Post.where('body', null).count()).toBe(2)
    })

    test('#3 a COMMIT that fails gives the connection back; the next query runs', async () => {
      const user = await newUser()
      if (database.driver === 'mysql') return // MySQL checks foreign keys at once, never at COMMIT
      if (database.driver === 'pgsql') {
        await sql`create table if not exists deferred_notes (id serial primary key, user_id bigint
          references users(id) deferrable initially deferred)`.execute(DB.kysely())
      }
      // A foreign key checked only at COMMIT, pointing nowhere: the COMMIT fails.
      const failing = () =>
        DB.transaction(async () => {
          if (database.driver === 'sqlite') {
            await sql`pragma defer_foreign_keys = on`.execute(DB.kysely())
            await Post.create({ title: 'orphan', userId: user.id + 1000 })
          } else {
            await sql`insert into deferred_notes (user_id) values (${user.id + 1000})`.execute(
              DB.kysely(),
            )
          }
        })
      // More than the pool has (PostgreSQL: 10), so a leaked connection would block the last ones.
      for (let attempt = 0; attempt < 12; attempt += 1) {
        await expect(settles(failing())).rejects.toThrow(/foreign key/i)
      }
      expect(await settles(Post.count())).toBe(0)
      expect(await settles(User.count())).toBe(1)
    })

    test('#5 the first column read inside and outside a transaction at once never deadlocks', async () => {
      const user = await newUser()
      await Post.create({ title: 'A', userId: user.id })
      // A fresh manager: no columns read yet.
      const fresh = DatabaseManager.using(opened.settings, opened.db)
      facades.bind(DatabaseManager, fresh)
      try {
        let entered!: () => void
        const inTransaction = new Promise<void>((resolve) => {
          entered = resolve
        })
        let go!: () => void
        const gate = new Promise<void>((resolve) => {
          go = resolve
        })
        const inside = fresh.transaction(async () => {
          entered()
          await gate
          return Post.count()
        })
        await inTransaction // the transaction has the connection (SQLite has only one)
        const outside = Post.count() // reads the columns: waits for the connection
        await sleep(30)
        go()
        expect(await settles(Promise.all([inside, outside]))).toEqual([1, 1])
      } finally {
        facades.bind(DatabaseManager, manager)
      }
    })

    test('#12 dates are stored as UTC text the same way on every database, whatever TZ the server has', async () => {
      const zone = process.env.TZ
      try {
        process.env.TZ = 'America/New_York'
        const user = await newUser()
        const post = await Post.create({
          title: 'Dated',
          userId: user.id,
          publishedAt: new Date('2026-12-10T03:00:00Z'),
          publishOn: new Date('2026-12-10T00:00:00Z'),
        })
        await user.update({ emailVerifiedAt: new Date('2026-12-10T03:00:00Z') })
        const text = database.driver === 'pgsql' ? sql.raw('text') : sql.raw('char')
        const stored = await sql<{ at: string; on: string }>`select
            cast(published_at as ${text}) as ${sql.id('at')},
            cast(publish_on as ${text}) as ${sql.id('on')} from posts`.execute(DB.kysely())
        expect(stored.rows[0]).toEqual({ at: '2026-12-10 03:00:00', on: '2026-12-10' })
        const verified = await sql<{
          at: string
        }>`select cast(email_verified_at as ${text}) as ${sql.id('at')} from users`.execute(
          DB.kysely(),
        )
        expect(verified.rows[0]?.at).toBe('2026-12-10 03:00:00')

        // Another server time zone reads the same moments.
        process.env.TZ = 'Asia/Tokyo'
        const read = await Post.findOrFail(post.id)
        expect(read.publishedAt?.toISOString()).toBe('2026-12-10T03:00:00.000Z')
        expect((read.publishOn as Date).toISOString()).toBe('2026-12-10T00:00:00.000Z')
        expect((await User.findOrFail(user.id)).emailVerifiedAt?.toISOString()).toBe(
          '2026-12-10T03:00:00.000Z',
        )
        expect(
          await Post.where('publishedAt', '>=', new Date('2026-12-10T03:00:00Z')).count(),
        ).toBe(1)
        // The way out reads and writes the same text (a Date on PostgreSQL and MySQL).
        const raw = await DB.kysely().selectFrom('posts').select('published_at').executeTakeFirst()
        const value = raw?.published_at
        expect(value instanceof Date ? value.toISOString() : value).toBe(
          database.driver === 'sqlite' ? '2026-12-10 03:00:00' : '2026-12-10T03:00:00.000Z',
        )
      } finally {
        if (zone === undefined) delete process.env.TZ
        else process.env.TZ = zone
      }
    })

    test('#12 APP_TIMEZONE: dates are stored as wall time of the app time zone, like Laravel', async () => {
      const settings: ConnectionSettings = { ...opened.settings, timezone: 'Asia/Kolkata' }
      // SQLite in memory is one connection; on a server, a new pool reads dates in Kolkata time.
      const db =
        database.driver === 'sqlite' ? opened.db : await openDatabase(settings, import.meta.dirname)
      const kolkata = DatabaseManager.using(settings, db)
      facades.bind(DatabaseManager, kolkata)
      try {
        const user = await newUser()
        const post = await Post.create({
          title: 'Kolkata',
          userId: user.id,
          publishedAt: new Date('2026-12-10T03:00:00Z'),
          publishOn: new Date('2026-12-09T18:30:00Z'), // midnight on the 10th in Kolkata
        })
        const text = database.driver === 'pgsql' ? sql.raw('text') : sql.raw('char')
        const stored = await sql<{ at: string; on: string }>`select
            cast(published_at as ${text}) as ${sql.id('at')},
            cast(publish_on as ${text}) as ${sql.id('on')} from posts`.execute(DB.kysely())
        expect(stored.rows[0]).toEqual({ at: '2026-12-10 08:30:00', on: '2026-12-10' })
        const read = await Post.findOrFail(post.id)
        expect(read.publishedAt?.toISOString()).toBe('2026-12-10T03:00:00.000Z')
        expect((read.publishOn as Date).toISOString()).toBe('2026-12-09T18:30:00.000Z')
      } finally {
        facades.bind(DatabaseManager, manager)
        if (db !== opened.db) await db.destroy()
      }
    })

    test('#15 transactions side by side inside one transaction get their own savepoints', async () => {
      const user = await newUser()
      const write = (title: string, wait: number) =>
        DB.transaction(async () => {
          await Post.create({ title, userId: user.id })
          await sleep(wait)
          await Post.create({ title: `${title} 2`, userId: user.id })
        })
      await DB.transaction(async () => {
        await Promise.all([write('a', 30), write('b', 0), write('c', 10)])
      })
      expect(await Post.count()).toBe(6)

      // One fails: only its own writes are undone.
      await DB.transaction(async () => {
        const results = await Promise.allSettled([
          write('d', 20),
          DB.transaction(async () => {
            await Post.create({ title: 'undone', userId: user.id })
            throw new Error('stop')
          }),
          write('e', 0),
        ])
        expect(results.map((result) => result.status)).toEqual([
          'fulfilled',
          'rejected',
          'fulfilled',
        ])
      })
      expect(await Post.count()).toBe(10)
      expect(await Post.where('title', 'undone').exists()).toBe(false)
    })

    test('#16 a change inside a JSON value is saved', async () => {
      const user = await newUser()
      const post = await Post.create({
        title: 'Themed',
        userId: user.id,
        meta: { theme: 'light', tags: ['a'] },
      })
      const meta = post.meta as { theme: string; tags: string[] }
      meta.theme = 'dark'
      meta.tags.push('b')
      await post.save()
      expect((await Post.findOrFail(post.id)).meta).toEqual({ theme: 'dark', tags: ['a', 'b'] })

      const read = await Post.findOrFail(post.id)
      ;(read.meta as { theme: string }).theme = 'blue'
      await read.save()
      expect((await Post.findOrFail(post.id)).meta).toEqual({ theme: 'blue', tags: ['a', 'b'] })
      // A Date changed in place is saved too.
      const dated = await Post.create({
        title: 'Dated',
        userId: user.id,
        publishedAt: new Date('2026-12-10T03:00:00Z'),
      })
      dated.publishedAt?.setUTCFullYear(2027)
      await dated.save()
      expect((await Post.findOrFail(dated.id)).publishedAt?.toISOString()).toBe(
        '2027-12-10T03:00:00.000Z',
      )
    })

    test('low: attach() values use model names and casts, and must be plain; sync([1, 1]) links once', async () => {
      const user = await newUser()
      const post = await Post.create({ title: 'Tagged', userId: user.id })
      const one = await Tag.create({ name: 'one' })
      const two = await Tag.create({ name: 'two' })
      await post
        .tags()
        .attach([one.id], { isFeatured: true, linkedAt: new Date('2026-12-10T03:00:00Z') })
      // The fixture's types.ts has no is_featured (this test adds it): read it untyped.
      const row = await (DB.kysely() as unknown as AnyKysely)
        .selectFrom('post_tag')
        .select(['is_featured', 'linked_at'])
        .executeTakeFirstOrThrow()
      expect(Boolean(row.is_featured)).toBe(true)
      expect(row.linked_at).not.toBeNull()
      await expect(post.tags().attach([two.id], { isFeatured: { a: 1 } as never })).rejects.toThrow(
        ModelError,
      )
      await expect(post.tags().attach([two.id], { nope: 1 } as never)).rejects.toThrow(
        "has no column 'nope'",
      )

      const synced = await post.tags().sync([two.id, two.id, one.id])
      expect(synced).toEqual({ attached: [two.id], detached: [] })
      expect(await DB.kysely().selectFrom('post_tag').selectAll().execute()).toHaveLength(2)
    })

    test('low: a model whose table has no id column can be created (MySQL read it back by id)', async () => {
      const user = await newUser()
      const post = await Post.create({ title: 'Tagged', userId: user.id })
      const tag = await Tag.create({ name: 'one' })
      const link = await PostTag.create({ postId: post.id, tagId: tag.id })
      expect(link.postId).toBe(post.id)
      expect(await PostTag.count()).toBe(1)
    })

    test('low: when the rollback fails too, the error of the work comes out', async () => {
      if (database.driver !== 'sqlite') return // SQLite lets the work end the transaction itself
      await expect(
        DB.transaction(async () => {
          await sql`commit`.execute(DB.kysely())
          throw new Error('the real problem')
        }),
      ).rejects.toThrow('the real problem')
      expect(await settles(Post.count())).toBe(0)
    })

    test('#13 sslmode in DATABASE_URL is used: a server without TLS refuses require', async () => {
      if (database.driver === 'sqlite') return
      const url = new URL(database.url)
      url.searchParams.set('sslmode', 'require')
      const settings = settingsFor(url.toString())
      const db = await openDatabase(settings, import.meta.dirname)
      try {
        if (database.driver === 'pgsql') {
          // The test server has no TLS: with sslmode=require, Marg must not send the password in clear.
          await expect(checkConnection(db)).rejects.toThrow(/SSL|TLS/i)
        } else {
          // MySQL 8 has TLS on: the connection is encrypted.
          const { rows } = await sql<{
            Value: string
          }>`show session status like 'Ssl_cipher'`.execute(db)
          expect(rows[0]?.Value).not.toBe('')
        }
      } finally {
        await db.destroy()
      }
      url.searchParams.set('sslmode', 'disable')
      const plain = await openDatabase(settingsFor(url.toString()), import.meta.dirname)
      await checkConnection(plain)
      await plain.destroy()
    })

    if (database.driver === 'sqlite') {
      test('#17 a SQLite rebuild keeps triggers and refuses tables with CHECK or COLLATE', async () => {
        const run = (name: string, up: Parameters<typeof migration>[0]['up']) =>
          migrator(opened.db, opened.settings, { [name]: migration({ up, down: () => {} }) })
            .migrate()
            .then(() =>
              facades.bind(DatabaseManager, DatabaseManager.using(opened.settings, opened.db)),
            )
        await sql`create table audited (id integer primary key, title varchar not null)`.execute(
          opened.db,
        )
        await sql`create table audit_log (title varchar)`.execute(opened.db)
        await sql`create trigger audited_insert after insert on audited
          begin insert into audit_log (title) values (new.title); end`.execute(opened.db)
        await run('change_audited', (schema) =>
          schema.table('audited', (table) => {
            table.string('title', 500).nullable().change()
          }),
        )
        await sql`insert into audited (title) values ('kept')`.execute(opened.db)
        const logged = await sql<{ title: string }>`select title from audit_log`.execute(opened.db)
        expect(logged.rows).toEqual([{ title: 'kept' }])

        await sql`create table checked (id integer primary key, price integer check (price >= 0),
          code varchar collate nocase)`.execute(opened.db)
        const change = run('change_checked', (schema) =>
          schema.table('checked', (table) => {
            table.bigInteger('price').nullable().change()
          }),
        )
        await expect(change).rejects.toThrow(MigrationError)
        await expect(change).rejects.toThrow(
          /Marg can't rebuild the SQLite table 'checked': it has a CHECK constraint, COLLATE/,
        )
        const kept = await sql<{
          sql: string
        }>`select sql from sqlite_master where name = 'checked'`.execute(opened.db)
        expect(kept.rows[0]?.sql).toContain('check (price >= 0)')
      })
    }
  })
}

describe('#12 wall time in a time zone', () => {
  test('UTC and zones with daylight saving, both ways', () => {
    const moment = new Date('2026-07-01T12:34:56.789Z')
    expect(wallTime(moment, 'UTC')).toBe('2026-07-01 12:34:56')
    expect(wallTime(moment, 'UTC', true)).toBe('2026-07-01 12:34:56.789')
    expect(wallTime(moment, 'America/New_York')).toBe('2026-07-01 08:34:56') // summer: -4
    expect(wallTime(new Date('2026-12-01T12:00:00Z'), 'America/New_York')).toBe(
      '2026-12-01 07:00:00', // winter: -5
    )
    expect(wallDate(new Date('2026-12-09T20:00:00Z'), 'Asia/Kolkata')).toBe('2026-12-10')
    for (const zone of ['UTC', 'America/New_York', 'Asia/Kolkata', 'Australia/Adelaide']) {
      for (const iso of ['2026-03-08T06:59:59Z', '2026-03-08T07:00:00Z', '2026-11-01T05:30:00Z']) {
        const date = new Date(iso)
        expect(parseWallTime(wallTime(date, zone), zone)?.toISOString(), `${zone} ${iso}`).toBe(
          date.toISOString(),
        )
      }
    }
    expect(parseWallTime('2026-12-10', 'Asia/Kolkata')?.toISOString()).toBe(
      '2026-12-09T18:30:00.000Z',
    )
    expect(parseWallTime('2026-12-10 09:30:00+02:00', 'UTC')?.toISOString()).toBe(
      '2026-12-10T07:30:00.000Z',
    )
    expect(parseWallTime('2026-12-10T09:30:00.5Z', 'Asia/Kolkata')?.toISOString()).toBe(
      '2026-12-10T09:30:00.500Z',
    )
    expect(parseWallTime('0000-00-00 00:00:00', 'UTC')).toBeUndefined()
    expect(parseWallTime('infinity', 'UTC')).toBeUndefined()
    expect(timeZoneProblem('Europe/Berlin')).toBeUndefined()
    expect(timeZoneProblem('Mars/Olympus')).toMatch(/not a time zone/)
  })
})

describe('#4 MariaDB keeps JSON as longtext with a json_valid() check', () => {
  /** A MariaDB that answers the column and check queries the way MariaDB 11 does. */
  function fakeMariadb(): AnyKysely {
    const answer = (query: string): QueryResult<unknown> => {
      if (/check_constraints/i.test(query)) {
        return {
          rows: [
            { TABLE_NAME: 'posts', CHECK_CLAUSE: 'json_valid(`meta`)' },
            { TABLE_NAME: 'posts', CHECK_CLAUSE: '`votes` >= 0' },
          ],
        }
      }
      return {
        rows: [
          {
            TABLE_NAME: 'posts',
            COLUMN_NAME: 'meta',
            DATA_TYPE: 'longtext',
            COLUMN_TYPE: 'longtext',
          },
          {
            TABLE_NAME: 'posts',
            COLUMN_NAME: 'body',
            DATA_TYPE: 'longtext',
            COLUMN_TYPE: 'longtext',
          },
        ],
      }
    }
    const connection = {
      executeQuery: async (compiled: { sql: string }) => answer(compiled.sql),
      streamQuery: async function* () {},
    }
    return new Kysely<object>({
      dialect: {
        createAdapter: () => new MysqlAdapter(),
        createDriver: () =>
          Object.assign(new DummyDriver(), { acquireConnection: async () => connection }),
        createIntrospector: (db) => new MysqlIntrospector(db),
        createQueryCompiler: () => new MysqlQueryCompiler(),
      },
    })
  }

  test('the column is read as JSON: parsed on read, written as JSON text', async () => {
    const columns = await readColumns(fakeMariadb(), 'mysql', 'mariadb')
    const [meta, body] = columns.get('posts') ?? []
    expect(meta).toMatchObject({ name: 'meta', cast: 'json' })
    expect(body).toMatchObject({ name: 'body', cast: undefined })
    const column = { name: 'meta', property: 'meta', cast: meta?.cast, jsonText: meta?.jsonText }
    expect(readValue(column, '{"theme":"dark"}', 'mysql')).toEqual({ theme: 'dark' })
    // MySQL's own JSON type comes parsed by the driver; a JSON string stays a string.
    const mysqlColumn = { name: 'meta', property: 'meta', cast: 'json' as const }
    expect(readValue(mysqlColumn, 'just text', 'mysql')).toBe('just text')
  })
})

describe('#13 DATABASE_URL query parameters and the ssl settings', () => {
  test('sslmode and sslrootcert are read from the URL and from config/database.ts', async () => {
    const { readConnectionSettings } = await import('../src/db/settings.js')
    const fromUrl = readConnectionSettings(
      {
        default: 'pgsql',
        connections: {
          pgsql: {
            driver: 'pgsql',
            url: 'postgres://u:p@db.example.com/app?sslmode=verify-full&sslrootcert=certs%2Fca.pem',
          },
        },
      },
      '/app',
    )
    expect(fromUrl).toMatchObject({ ssl: { mode: 'verify-full', rootCert: '/app/certs/ca.pem' } })
    const fromConfig = readConnectionSettings(
      {
        default: 'mysql',
        connections: { mysql: { driver: 'mysql', database: 'app', sslmode: 'require' } },
      },
      '/app',
    )
    expect(fromConfig).toMatchObject({ ssl: { mode: 'require' } })
    // MySQL's own spelling works too.
    expect(
      readConnectionSettings(
        {
          default: 'mysql',
          connections: { mysql: { driver: 'mysql', url: 'mysql://u@h/app?ssl-mode=REQUIRED' } },
        },
        '/app',
      ),
    ).toMatchObject({ ssl: { mode: 'require' } })
    const none = readConnectionSettings(
      { default: 'x', connections: { x: { driver: 'pgsql', url: 'postgres://u@h/app' } } },
      '/app',
    )
    expect(none).not.toHaveProperty('ssl')
  })

  test('an unknown parameter or sslmode is an error, never ignored', async () => {
    const { readConnectionSettings } = await import('../src/db/settings.js')
    const settings = (url: string) => () =>
      readConnectionSettings({ default: 'x', connections: { x: { driver: 'pgsql', url } } }, '/app')
    expect(settings('postgres://u:secret@h/app?ssl=true')).toThrow(DatabaseConfigError)
    expect(settings('postgres://u:secret@h/app?ssl=true')).toThrow(
      "DATABASE_URL has '?ssl=…', which Marg does not read. It reads: sslmode, sslrootcert.",
    )
    expect(settings('postgres://u:secret@h/app?sslmode=prefer')).toThrow(
      /sslmode 'prefer' can't be used: .*Use require, verify-ca or verify-full/,
    )
    expect(settings('postgres://u:secret@h/app?sslmode=sometimes')).toThrow(DatabaseConfigError)
  })
})
