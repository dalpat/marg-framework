/**
 * `database/types.ts` from the migrations: the replay (no database), `db:types --check`,
 * `marg build`'s check, `marg serve`'s trigger, and the check that the types say what the models
 * really give on SQLite, PostgreSQL and MySQL.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { sql } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { build } from '../src/cli/build.js'
import { databaseTypes } from '../src/cli/database.js'
import { watchMigrations } from '../src/cli/serve.js'
import { startFacadeRoot, stopFacadeRoot } from '../src/core/facade.js'
import { checkConnection, createDatabase, openDatabase } from '../src/db/connect.js'
import { MigrationError } from '../src/db/errors.js'
import { DatabaseManager, DB } from '../src/db/manager.js'
import { type Migration, migration } from '../src/db/migration.js'
import { replayMigrations } from '../src/db/replay.js'
import type { AnyKysely } from '../src/db/schema.js'
import { renderMigrationTypes, type TypeTable, typesFromMigrations } from '../src/db/types-file.js'
import { Model } from '../src/orm/index.js'
import { migrator, settingsFor, testDatabases } from './db-helpers.js'
import { Tag } from './fixtures/models-app/src/models/Tag.js'

/** Replays migrations given as objects, in order. */
function replay(migrations: Readonly<Record<string, Migration>>) {
  return replayMigrations(
    Object.entries(migrations).map(([name, migration]) => ({
      name,
      path: `${name}.ts`,
      migration,
    })),
  )
}

/** `table.column: type` lines of the replayed tables, as types.ts writes them. */
async function typeLines(migrations: Readonly<Record<string, Migration>>) {
  const { tables, warnings } = await replay(migrations)
  return {
    lines: typesFromMigrations(tables).flatMap((table) =>
      table.columns.map((column) => `${table.name}.${column.name}: ${column.type}`),
    ),
    warnings,
  }
}

const noDown = async () => {}

/** `marg build`'s start-up check, from `pnpm build` (the source has only check-app.ts). */
const builtCheckApp = resolve(import.meta.dirname, '../dist/cli/check-app.js')

describe('replaying migrations in memory', () => {
  test('create, then add, change, rename and drop columns, rename and drop tables', async () => {
    const { lines, warnings } = await typeLines({
      '1_create_posts': migration({
        up: (schema) =>
          schema.create('posts', (table) => {
            table.id()
            table.foreignId('user_id').constrained()
            table.string('title')
            table.text('body').nullable()
            table.boolean('published').default(false)
            table.integer('votes').default(0)
            table.timestamps()
          }),
        down: noDown,
      }),
      '2_change_posts': migration({
        up: async (schema) => {
          await schema.table('posts', (table) => {
            table.decimal('price', 10, 2).nullable()
            table.json('meta').nullable()
            table.string('title', 500).nullable().change()
            table.renameColumn('body', 'content')
            table.dropColumn('votes')
            table.date('publish_on').nullable()
            table.index('title')
          })
          await schema.create('drafts', (table) => {
            table.id()
          })
        },
        down: noDown,
      }),
      '3_more': migration({
        up: async (schema) => {
          await schema.rename('posts', 'articles')
          await schema.drop('drafts')
          if (!(await schema.hasTable('tags'))) {
            await schema.create('tags', (table) => {
              table.bigInteger('id')
              table.dateTime('seen_at')
            })
          }
          if (await schema.hasColumn('articles', 'content')) {
            await schema.table('articles', (table) => table.text('content').change())
          }
        },
        down: noDown,
      }),
    })
    expect(warnings).toEqual([])
    expect(lines).toEqual([
      'articles.id: Generated<number>',
      'articles.user_id: number',
      'articles.title: string | null',
      'articles.content: string',
      'articles.published: Generated<Bool>',
      'articles.created_at: Timestamp | null',
      'articles.updated_at: Timestamp | null',
      'articles.price: Numeric | null',
      'articles.meta: Json | null',
      'articles.publish_on: Timestamp | null',
      'tags.id: number',
      'tags.seen_at: Timestamp',
    ])
  })

  test('table.uuid() is a string', async () => {
    const { lines } = await typeLines({
      '1_create_things': migration({
        up: (schema) =>
          schema.create('things', (table) => {
            table.uuid('uuid')
            table.uuid('parent_uuid').nullable()
          }),
        down: noDown,
      }),
    })
    expect(lines).toEqual(['things.uuid: string', 'things.parent_uuid: string | null'])
  })

  test('the file: helper types, DB, Casts (decimal too) and the module augmentation', async () => {
    const { tables } = await replay({
      '1_create': migration({
        up: (schema) =>
          schema.create('order_lines', (table) => {
            table.id()
            table.boolean('paid')
            table.decimal('price')
            table.json('meta')
          }),
        down: noDown,
      }),
    })
    expect(renderMigrationTypes(typesFromMigrations(tables))).toBe(
      `// The tables of the app, from the migrations in database/migrations (\`marg db:types\`).
// Generated: do not edit, and commit it. \`marg serve\` updates it when a migration changes;
// \`marg db:types --check\` fails when it is out of date. Names are the database names (snake_case).

import type { ColumnType, Generated } from 'marg/db'

export type JsonValue = JsonArray | JsonObject | JsonPrimitive
export type JsonArray = JsonValue[]
export type JsonObject = { [key: string]: JsonValue | undefined }
export type JsonPrimitive = boolean | number | string | null

/** true/false on PostgreSQL; 1/0 on SQLite, MySQL and MariaDB. Models give a boolean. */
export type Bool = boolean | number
/** Exact text like '10.50'; a number on SQLite. Models give the text. */
export type Numeric = string | number
/** The parsed value on PostgreSQL and MySQL; text on SQLite. Written as JSON text. Models give the value. */
export type Json = ColumnType<JsonValue, string, string>

export interface OrderLinesTable {
  id: Generated<number>
  paid: Bool
  price: Numeric
  meta: Json
}

/** Every table, by name. */
export interface DB {
  order_lines: OrderLinesTable
}

/** The columns models cast: to boolean, to Date (date), from JSON (json), to exact text (decimal). */
export interface Casts {
  order_lines: {
    paid: 'boolean'
    price: 'decimal'
    meta: 'json'
  }
}

declare module 'marg/db' {
  interface DatabaseTables extends DB {}
  interface DatabaseCasts extends Casts {}
}
`,
    )
  })

  test('data steps (models, DB.kysely(), transactions) are skipped without a word', async () => {
    const { lines, warnings } = await typeLines({
      '1_create_tags': migration({
        up: async (schema) => {
          await schema.create('tags', (table) => {
            table.id()
            table.string('name')
          })
          await Tag.create({ name: 'welcome' })
          for (const tag of await Tag.all()) await tag.update({ name: 'never runs' })
          await DB.transaction(async () => {
            await DB.transaction(async () => {
              await DB.kysely().updateTable('tags').set({ name: 'x' }).execute()
            })
          })
          await schema.table('tags', (table) => table.string('slug').nullable())
        },
        down: noDown,
      }),
    })
    expect(warnings).toEqual([])
    expect(lines).toEqual([
      'tags.id: Generated<number>',
      'tags.name: string',
      'tags.slug: string | null',
    ])
  })

  test('raw SQL gives a warning, and the rest is still read', async () => {
    const { lines, warnings } = await typeLines({
      '2026_01_01_000000_create_tags': migration({
        up: (schema) => schema.create('tags', (table) => table.id()),
        down: noDown,
      }),
      '2026_01_02_000000_raw_sql': migration({
        up: async (schema) => {
          await sql`create table legacy (id integer)`.execute(DB.kysely())
          await DB.kysely().schema.alterTable('tags').addColumn('x', 'text').execute()
          // A table only the raw SQL made: changes to it are skipped, not an error.
          await schema.table('legacy', (table) => table.string('name'))
          await schema.table('tags', (table) => table.string('name'))
        },
        down: noDown,
      }),
    })
    expect(warnings).toEqual([
      "The migration 2026_01_02_000000_raw_sql runs raw SQL, so its schema changes can't be read; " +
        'types may be incomplete. Use `marg db:types --from-database`.',
    ])
    expect(lines).toEqual(['tags.id: Generated<number>', 'tags.name: string'])
  })

  test('a data step that fails without a database gives a warning', async () => {
    const { warnings } = await typeLines({
      '1_create_tags': migration({
        up: async (schema) => {
          await schema.create('tags', (table) => {
            table.id()
            table.string('name')
          })
          await Tag.query().where('name', 'welcome').firstOrFail()
        },
        down: noDown,
      }),
    })
    expect(warnings).toEqual([
      expect.stringMatching(
        /^The migration 1_create_tags stopped during the replay: .*types may be incomplete\. Use `marg db:types --from-database`\.$/,
      ),
    ])
  })

  test('what the database would refuse stops the replay with a clear error', async () => {
    const changeMissing = replay({
      '1_change': migration({
        up: (schema) => schema.table('posts', (table) => table.string('title')),
        down: noDown,
      }),
    })
    await expect(changeMissing).rejects.toThrow(MigrationError)
    await expect(changeMissing).rejects.toThrow(
      "The migration 1_change can't run: it changes the table 'posts', which does not exist. " +
        '`marg migrate` would fail the same way. Fix the migration.',
    )
    await expect(
      replay({
        '1_create': migration({
          up: (schema) => {
            // Not awaited: still checked.
            void schema.create('posts', (table) => table.id())
            void schema.table('posts', (table) => table.dropColumn('title'))
          },
          down: noDown,
        }),
      }),
    ).rejects.toThrow("the table 'posts' has no column 'title'")
  })
})

describe('db:types --check and marg build', () => {
  const starter = resolve(import.meta.dirname, '../../../starter')
  let appFolder: string
  let output: string[]
  const log = (line: string) => output.push(line)

  beforeEach(() => {
    appFolder = join(
      import.meta.dirname,
      `.tmp-types-${process.pid}-${Math.random().toString(36).slice(2)}`,
    )
    cpSync(starter, appFolder, {
      recursive: true,
      filter: (file) => !/node_modules|dist|\.sqlite$/.test(file),
    })
    output = []
    vi.stubEnv('APP_ENV', 'local')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(appFolder, { recursive: true, force: true })
  })

  const addPostsMigration = (extra = '') =>
    writeFileSync(
      join(appFolder, 'database/migrations/2026_12_10_000000_create_posts_table.ts'),
      `import { migration } from 'marg/db'

export default migration({
  up: (schema) =>
    schema.create('posts', (table) => {
      table.id()
      table.string('title')${extra}
    }),
  down: (schema) => schema.drop('posts'),
})
`,
    )

  test('--check passes when types.ts matches, fails with what differs, and writes nothing', async () => {
    expect(await databaseTypes({ appFolder, log, check: true })).toBe(0)
    expect(output).toEqual(['database/types.ts matches the migrations.'])

    addPostsMigration()
    const before = readFileSync(join(appFolder, 'database/types.ts'), 'utf8')
    output = []
    expect(await databaseTypes({ appFolder, log, check: true })).toBe(1)
    expect(output).toEqual([
      'database/types.ts does not match the migrations:\n' +
        '  posts: missing from types.ts\n' +
        'Run `marg db:types`, then commit it.',
    ])
    expect(readFileSync(join(appFolder, 'database/types.ts'), 'utf8')).toBe(before)

    await databaseTypes({ appFolder, log: () => {} })
    addPostsMigration("\n      table.boolean('published').default(false)")
    const users = join(appFolder, 'database/migrations/0001_01_01_000000_create_users_table.ts')
    writeFileSync(
      users,
      readFileSync(users, 'utf8')
        .replace("table.string('name')", "table.string('name').nullable()")
        .replace("table.string('remember_token', 100).nullable()\n", ''),
    )
    output = []
    expect(await databaseTypes({ appFolder, log, check: true })).toBe(1)
    expect(output).toEqual([
      'database/types.ts does not match the migrations:\n' +
        '  posts.published: missing from types.ts\n' +
        '  users.name: types.ts has `string`, the migrations give `string | null`\n' +
        '  users.remember_token: in types.ts, but not in the migrations\n' +
        'Run `marg db:types`, then commit it.',
    ])

    await databaseTypes({ appFolder, log: () => {} })
    output = []
    expect(await databaseTypes({ appFolder, log, check: true })).toBe(0)
  })

  test('marg build stops when its start-up checks can not run (never skips them)', async () => {
    await expect(
      build(appFolder, log, { checkAppScript: join(appFolder, 'missing/check-app.js') }),
    ).rejects.toThrow("marg build could not run Marg's start-up checks")
    const failing = join(appFolder, 'failing-check.js')
    writeFileSync(failing, 'process.exit(1)\n')
    await expect(build(appFolder, log, { checkAppScript: failing })).rejects.toThrow(
      "marg build could not run Marg's start-up checks (exit code 1)",
    )
  })

  test('marg build stops when types.ts does not match the migrations', async () => {
    addPostsMigration()
    // The built check-app.js (this test runs the source, which has only check-app.ts).
    await expect(build(appFolder, log, { checkAppScript: builtCheckApp })).rejects.toThrow(
      'database/types.ts does not match the migrations:\n' +
        '  posts: missing from types.ts\n' +
        'Run `marg db:types`, then commit it.',
    )
  })
})

test('marg serve: a migration file added, changed or removed runs db:types', async () => {
  const appFolder = join(
    import.meta.dirname,
    `.tmp-watch-${process.pid}-${Math.random().toString(36).slice(2)}`,
  )
  mkdirSync(join(appFolder, 'database'), { recursive: true })
  let changes = 0
  const watcher = watchMigrations(appFolder, () => {
    changes += 1
  })
  const settle = () => new Promise((done) => setTimeout(done, 400))
  try {
    // Other files in database/ (the SQLite file) do not count.
    writeFileSync(join(appFolder, 'database/database.sqlite'), '')
    await settle()
    expect(changes).toBe(0)

    // The folder is made after `marg serve` started, then a migration is added.
    mkdirSync(join(appFolder, 'database/migrations'))
    const file = join(appFolder, 'database/migrations/2026_12_10_000000_create_posts_table.ts')
    writeFileSync(file, '// one\n')
    await settle()
    expect(changes).toBe(1)

    writeFileSync(file, '// two\n')
    await settle()
    expect(changes).toBe(2)

    rmSync(file)
    await settle()
    expect(changes).toBe(3)
  } finally {
    watcher.close()
    rmSync(appFolder, { recursive: true, force: true })
  }
})

// ----- The types agree with what the models give, on every database -----

/** Every column type a migration can make, with a value to write. */
const everyType = migration({
  up: (schema) =>
    schema.create('every_types', (table) => {
      table.id()
      table.string('a_string')
      table.text('a_text')
      table.integer('an_integer')
      table.bigInteger('a_big_integer')
      table.foreignId('a_foreign_id')
      table.boolean('a_boolean')
      table.decimal('a_decimal', 8, 2)
      table.date('a_date')
      table.dateTime('a_date_time')
      table.timestamp('a_timestamp')
      table.json('a_json')
      table.string('a_nullable').nullable()
      table.boolean('a_default').default(true)
      table.timestamps()
    }),
  down: (schema) => schema.drop('every_types'),
})

const values: Record<string, unknown> = {
  aString: 'hello',
  aText: 'a long text',
  anInteger: 7,
  aBigInteger: 1_234_567_890_123,
  aForeignId: 42,
  aBoolean: true,
  aDecimal: 10.5,
  aDate: new Date('2026-12-10T00:00:00Z'),
  aDateTime: new Date('2026-12-10T09:30:00Z'),
  aTimestamp: new Date('2026-12-10T09:30:00Z'),
  aJson: { tags: ['a', 'b'], count: 2 },
}

/** The type a model gives for a column, as `orm/types.ts` reads `database/types.ts`. */
function modelType(column: TypeTable['columns'][number]) {
  const read = { boolean: 'boolean', date: 'Date', json: 'JsonValue', decimal: 'string' }
  const base = column.type.replace(/^Generated<(.*)>$/, '$1').replace(/ \| null$/, '')
  return column.cast === undefined ? base : read[column.cast]
}

/** Whether a value fits a type of the generated file (models' types, or `DB.kysely()`'s). */
function fits(type: string, value: unknown): boolean {
  switch (type) {
    case 'number':
      return typeof value === 'number'
    case 'string':
      return typeof value === 'string'
    case 'boolean':
      return typeof value === 'boolean'
    case 'Date':
      return value instanceof Date && !Number.isNaN(value.getTime())
    case 'JsonValue':
    case 'Json':
      return value !== undefined
    case 'Bool':
      return typeof value === 'boolean' || typeof value === 'number'
    case 'Numeric':
      return typeof value === 'string' || typeof value === 'number'
    case 'Timestamp':
      return value instanceof Date || typeof value === 'string'
    default:
      throw new Error(`No check for the type ${type}`)
  }
}

interface EveryTypesModel {
  create(attributes: Record<string, unknown>): Promise<{ id: number }>
  findOrFail(id: number): Promise<Record<string, unknown>>
}

for (const database of testDatabases()) {
  test(`${database.driver}: the types from the migrations are what models and DB.kysely() give`, async () => {
    const { tables } = await replay({ '1_every_type': everyType })
    const [table] = typesFromMigrations(tables)
    if (table === undefined) throw new Error('No table replayed')

    let url = database.url
    let name: string | undefined
    if (database.driver !== 'sqlite') {
      name = `marg_types_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
      const serverUrl = new URL(database.url)
      serverUrl.pathname = `/${name}`
      url = serverUrl.toString()
      await createDatabase(settingsFor(url), import.meta.dirname)
    }
    const settings = settingsFor(url)
    const db: AnyKysely = await openDatabase(settings, import.meta.dirname)
    const facades = startFacadeRoot()
    try {
      await checkConnection(db)
      facades.bind(DatabaseManager, DatabaseManager.using(settings, db))
      await migrator(db, settings, { '1_every_type': everyType }).migrate()

      class EveryType extends Model<'users'> {
        static override table = 'every_types'
      }
      const models = EveryType as unknown as EveryTypesModel
      const { id } = await models.create(values)
      const model = await models.findOrFail(id)
      const raw = (await db
        .selectFrom('every_types')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirstOrThrow()) as Record<string, unknown>

      const wrong: string[] = []
      for (const column of table.columns) {
        const property = column.name.replace(/_([a-z])/g, (_, letter: string) =>
          letter.toUpperCase(),
        )
        const nullable = column.type.endsWith(' | null')
        const value = model[property]
        if (!(nullable && value === null) && !fits(modelType(column), value)) {
          wrong.push(`model ${column.name}: ${modelType(column)}, got ${String(value)}`)
        }
        const rawType = column.type.replace(/^Generated<(.*)>$/, '$1').replace(/ \| null$/, '')
        const rawValue = raw[column.name]
        if (!(nullable && rawValue === null) && !fits(rawType, rawValue)) {
          wrong.push(`DB.kysely() ${column.name}: ${rawType}, got ${String(rawValue)}`)
        }
      }
      expect(wrong).toEqual([])
      // Exact text with the column's digits, the same on every database.
      expect(model.aDecimal).toBe('10.50')
      expect(model.aJson).toEqual(values.aJson)
      expect(model.aNullable).toBe(null)
      expect(model.aDefault).toBe(true)
    } finally {
      stopFacadeRoot(facades)
      if (database.driver === 'sqlite') await db.destroy()
      else {
        await db.destroy()
        const admin = await openDatabase(settingsFor(database.url), import.meta.dirname)
        await sql`drop database if exists ${sql.id(name as string)}`.execute(admin)
        await admin.destroy()
      }
    }
  })
}
