import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { sql } from 'kysely'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  databaseTypes,
  makeMigration,
  migrate,
  migrateFresh,
  migrateRollback,
  migrateStatus,
} from '../src/cli/database.js'
import { openDatabase } from '../src/db/connect.js'
import { DatabaseConnectionError } from '../src/db/errors.js'
import { settingsFor } from './db-helpers.js'

const starter = resolve(import.meta.dirname, '../../../starter')
let appFolder: string
let output: string[]
const log = (line: string) => output.push(line)

beforeEach(() => {
  // A copy of the starter, as `marg new` makes it (no packages: Vitest resolves 'marg/db').
  appFolder = join(
    import.meta.dirname,
    `.tmp-db-${process.pid}-${Math.random().toString(36).slice(2)}`,
  )
  cpSync(starter, appFolder, {
    recursive: true,
    filter: (file) => !/node_modules|dist|\.sqlite$/.test(file),
  })
  output = []
  for (const name of ['DB_CONNECTION', 'DATABASE_URL', 'DB_HOST', 'DB_PORT', 'DB_DATABASE']) {
    vi.stubEnv(name, '')
  }
  vi.stubEnv('APP_ENV', 'local')
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(appFolder, { recursive: true, force: true })
})

const migrationFiles = () => readdirSync(join(appFolder, 'database', 'migrations')).sort()
const now = new Date(2026, 11, 10, 9, 5, 7)

test('make:migration names the file with the time, and guesses the table like Laravel', () => {
  const create = makeMigration({ appFolder, name: 'create_posts_table', now, log })
  const change = makeMigration({ appFolder, name: 'add_votes_to_posts_table', now, log })
  const blank = makeMigration({ appFolder, name: 'FixOldData', now, log })

  expect(migrationFiles()).toEqual([
    '0001_01_01_000000_create_users_table.ts',
    '0001_01_01_000001_create_cache_table.ts',
    '0001_01_01_000002_create_personal_access_tokens_table.ts',
    '2026_12_10_090507_add_votes_to_posts_table.ts',
    '2026_12_10_090507_create_posts_table.ts',
    '2026_12_10_090507_fix_old_data.ts',
  ])
  expect(readFileSync(create, 'utf8')).toBe(`import { migration } from 'marg/db'

export default migration({
  up: (schema) =>
    schema.create('posts', (table) => {
      table.id()
      table.timestamps()
    }),

  down: (schema) => schema.dropIfExists('posts'),
})
`)
  expect(readFileSync(change, 'utf8')).toBe(`import { migration } from 'marg/db'

export default migration({
  up: (schema) =>
    schema.table('posts', (table) => {
      //
    }),

  down: (schema) =>
    schema.table('posts', (table) => {
      //
    }),
})
`)
  expect(readFileSync(blank, 'utf8')).toContain('up: async (schema) => {\n    //\n  },')
  expect(output).toEqual([
    'Created the migration database/migrations/2026_12_10_090507_create_posts_table.ts',
    'Created the migration database/migrations/2026_12_10_090507_add_votes_to_posts_table.ts',
    'Created the migration database/migrations/2026_12_10_090507_fix_old_data.ts',
  ])
})

test('make:migration --create and --table choose the stub; names must be new and snake_case', () => {
  const create = makeMigration({ appFolder, name: 'posts', create: 'articles', now, log })
  const change = makeMigration({ appFolder, name: 'tweak', table: 'articles', now, log })
  expect(readFileSync(create, 'utf8')).toContain("schema.create('articles'")
  expect(readFileSync(change, 'utf8')).toContain("schema.table('articles'")

  expect(() => makeMigration({ appFolder, name: 'create_users_table', log })).toThrow(
    'A migration named create_users_table already exists: database/migrations/0001_01_01_000000_create_users_table.ts',
  )
  expect(() => makeMigration({ appFolder, name: 'drop ../../etc', log })).toThrow(
    'cannot be a migration name',
  )
})

test('migrate creates a missing SQLite file (no terminal: the default answer, yes), then migrates', async () => {
  mkdirSync(join(appFolder, 'node_modules'))
  expect(existsSync(join(appFolder, 'database/database.sqlite'))).toBe(false)

  expect(await migrate({ appFolder, log })).toBe(0)

  expect(existsSync(join(appFolder, 'database/database.sqlite'))).toBe(true)
  expect(output[0]).toBe(
    'The SQLite database file database/database.sqlite does not exist. Create it? (yes/no) [yes]: ' +
      'yes (not a terminal: the default answer)',
  )
  expect(output[1]).toBe('Created: the SQLite database file database/database.sqlite.')
  expect(output.slice(2, 4)).toEqual([
    '\n  Running migrations.\n',
    expect.stringMatching(/^ {2}0001_01_01_000000_create_users_table \.+ [\d.]+ms DONE$/),
  ])
  // `marg migrate` only changes the database: it writes no types.
  expect(output.some((line) => line.includes('types.ts'))).toBe(false)

  output = []
  expect(await migrate({ appFolder, log })).toBe(0)
  expect(output).toEqual(['\n  Nothing to migrate.\n'])
})

test('migrate stops when the user says no to creating the database', async () => {
  const confirm = async () => false
  expect(await migrate({ appFolder, log, confirm })).toBe(1)
  expect(output).toEqual(['Cancelled: the database was not created.'])
  expect(existsSync(join(appFolder, 'database/database.sqlite'))).toBe(false)
})

test('status, rollback, --step and fresh', async () => {
  makeMigration({ appFolder, name: 'create_posts_table', now, log })
  makeMigration({ appFolder, name: 'create_tags_table', now: new Date(2026, 11, 11), log })
  await migrate({ appFolder, log })

  output = []
  await migrateStatus({ appFolder, log })
  expect(output).toEqual([
    '',
    '  Migration name ................................................ Batch / Status',
    '  0001_01_01_000000_create_users_table ................................. [1] Ran',
    '  0001_01_01_000001_create_cache_table ................................. [1] Ran',
    '  0001_01_01_000002_create_personal_access_tokens_table ................ [1] Ran',
    '  2026_12_10_090507_create_posts_table ................................. [1] Ran',
    '  2026_12_11_000000_create_tags_table .................................. [1] Ran',
    '',
  ])

  output = []
  expect(await migrateRollback({ appFolder, log, steps: 1 })).toBe(0)
  expect(output[1]).toMatch(/^ {2}2026_12_11_000000_create_tags_table \.+ [\d.]+ms DONE$/)

  output = []
  await migrateStatus({ appFolder, log })
  expect(output[6]).toBe(
    '  2026_12_11_000000_create_tags_table .................................. Pending',
  )

  output = []
  await migrateFresh({ appFolder, log })
  expect(output.slice(0, 2)).toEqual([
    '\n  Dropping all tables.\n',
    expect.stringMatching(/^ {2}7 table\(s\) \.+ [\d.]+ms DONE$/),
  ])
  expect(output.filter((line) => line.endsWith('DONE'))).toHaveLength(6)

  output = []
  await migrateRollback({ appFolder, log })
  expect(output.filter((line) => line.endsWith('DONE'))).toHaveLength(5)
  output = []
  await migrateRollback({ appFolder, log })
  expect(output).toEqual(['\n  Nothing to roll back.\n'])
})

test('in production, commands that change the database ask first (no terminal: no)', async () => {
  vi.stubEnv('APP_ENV', 'production')

  expect(await migrate({ appFolder, log })).toBe(1)
  expect(output).toEqual([
    'The app is in production (APP_ENV=production). Do you really want to run this command? ' +
      '(yes/no) [no]: no (not a terminal: the default answer)',
    'Cancelled. Add --force to run it without the question.',
  ])
  expect(existsSync(join(appFolder, 'database/database.sqlite'))).toBe(false)

  expect(await migrate({ appFolder, log, force: true })).toBe(0)
  expect(existsSync(join(appFolder, 'database/database.sqlite'))).toBe(true)
})

test('db:types writes database/types.ts from the migrations, with no database; the starter ships the same file', async () => {
  const shipped = readFileSync(join(appFolder, 'database/types.ts'), 'utf8')
  rmSync(join(appFolder, 'database/types.ts'))

  expect(await databaseTypes({ appFolder, log })).toBe(0)
  expect(output).toEqual(['Wrote database/types.ts from the migrations.'])
  expect(existsSync(join(appFolder, 'database/database.sqlite'))).toBe(false)
  const written = readFileSync(join(appFolder, 'database/types.ts'), 'utf8')
  expect(
    written,
  ).toBe(`// The tables of the app, from the migrations in database/migrations (\`marg db:types\`).
// Generated: do not edit, and commit it. \`marg serve\` updates it when a migration changes;
// \`marg db:types --check\` fails when it is out of date. Names are the database names (snake_case).

import type { ColumnType, Generated } from 'marg/db'

export type JsonValue = JsonArray | JsonObject | JsonPrimitive
export type JsonArray = JsonValue[]
export type JsonObject = { [key: string]: JsonValue | undefined }
export type JsonPrimitive = boolean | number | string | null

/** A Date on PostgreSQL, MySQL and MariaDB; text on SQLite. Models give a Date. */
export type Timestamp = Date | string
/** The parsed value on PostgreSQL and MySQL; text on SQLite. Written as JSON text. Models give the value. */
export type Json = ColumnType<JsonValue, string, string>

export interface CacheTable {
  key: string
  value: string
  expiration: number
}

export interface CacheLocksTable {
  key: string
  owner: string
  expiration: number
}

export interface PersonalAccessTokensTable {
  id: Generated<number>
  tokenable_type: string
  tokenable_id: number
  name: string
  token: string
  abilities: Json | null
  last_used_at: Timestamp | null
  expires_at: Timestamp | null
  created_at: Timestamp | null
  updated_at: Timestamp | null
}

export interface SessionsTable {
  id: string
  user_id: number | null
  ip_address: string | null
  user_agent: string | null
  payload: string
  last_activity: number
}

export interface UsersTable {
  id: Generated<number>
  name: string
  email: string
  email_verified_at: Timestamp | null
  password: string
  remember_token: string | null
  created_at: Timestamp | null
  updated_at: Timestamp | null
}

/** Every table, by name. */
export interface DB {
  cache: CacheTable
  cache_locks: CacheLocksTable
  personal_access_tokens: PersonalAccessTokensTable
  sessions: SessionsTable
  users: UsersTable
}

/** The columns models cast: to boolean, to Date (date), from JSON (json), to exact text (decimal). */
export interface Casts {
  personal_access_tokens: {
    abilities: 'json'
    last_used_at: 'date'
    expires_at: 'date'
    created_at: 'date'
    updated_at: 'date'
  }
  users: {
    email_verified_at: 'date'
    created_at: 'date'
    updated_at: 'date'
  }
}

declare module 'marg/db' {
  interface DatabaseTables extends DB {}
  interface DatabaseCasts extends Casts {}
}
`)
  expect(shipped).toBe(written)

  output = []
  await databaseTypes({ appFolder, log })
  expect(output).toEqual(['database/types.ts is up to date.'])
})

test('db:types --from-database before the database exists says how to create it', async () => {
  await expect(databaseTypes({ appFolder, log, fromDatabase: true })).rejects.toThrow(
    'The SQLite database file database/database.sqlite does not exist yet. Run `marg migrate` to create it.',
  )
})

test('db:types --from-database reads the live database, and --check leaves that file alone', async () => {
  await migrate({ appFolder, log: () => {} })
  expect(await databaseTypes({ appFolder, log, fromDatabase: true })).toBe(0)
  expect(output).toEqual(['Wrote database/types.ts from the sqlite database.'])
  const types = readFileSync(join(appFolder, 'database/types.ts'), 'utf8')
  expect(types.split('\n')[0]).toBe(
    '// The tables of the database (sqlite), as `marg db:types --from-database` read them.',
  )
  expect(types).toContain('  email_verified_at: string | null\n')

  output = []
  expect(await databaseTypes({ appFolder, log, check: true })).toBe(0)
  expect(output).toEqual([
    'database/types.ts was read from a database (`marg db:types --from-database`), so it is not checked against the migrations.',
  ])
})

test('an unreachable database gives a clear message naming the host and the .env keys', async () => {
  const port = await closedPort()
  vi.stubEnv('DB_CONNECTION', 'pgsql')
  vi.stubEnv('DB_PORT', String(port))
  vi.stubEnv('DB_DATABASE', 'shop')

  const migrating = migrate({ appFolder, log })
  await expect(migrating).rejects.toThrow(DatabaseConnectionError)
  await expect(migrating).rejects.toThrow(
    `Marg cannot connect to the PostgreSQL database 'shop' at 127.0.0.1:${port}: nothing answers there (connection refused).\n` +
      'Is the PostgreSQL server running? Check DB_CONNECTION, DB_HOST, DB_PORT in .env.',
  )

  vi.stubEnv('DATABASE_URL', `mysql://root@127.0.0.1:${port}/shop`)
  await expect(migrateStatus({ appFolder, log })).rejects.toThrow(
    `Marg cannot connect to the MySQL database 'shop' at 127.0.0.1:${port}: nothing answers there (connection refused).\n` +
      'Is the MySQL server running? Check DATABASE_URL in .env.',
  )
})

for (const [driver, url] of [
  ['pgsql', process.env.MARG_TEST_PGSQL_URL],
  ['mysql', process.env.MARG_TEST_MYSQL_URL],
] as const) {
  test.skipIf(!url)(
    `${driver}: migrate creates a missing database, then db:types --from-database reads it`,
    async () => {
      const name = `marg_created_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
      const serverUrl = new URL(url as string)
      serverUrl.pathname = `/${name}`
      vi.stubEnv('DATABASE_URL', serverUrl.toString())
      try {
        expect(await migrate({ appFolder, log, force: true })).toBe(0)
        expect(output[0]).toMatch(/^Created: the (PostgreSQL|MySQL) database 'marg_created_/)
        await databaseTypes({ appFolder, log, fromDatabase: true })
        const types = readFileSync(join(appFolder, 'database/types.ts'), 'utf8')
        expect(types).toContain(`// The tables of the database (${driver}),`)
        expect(types).toContain('  email_verified_at: Timestamp | null\n')
        expect(types).toContain(
          'export type Timestamp = ColumnType<Date, Date | string, Date | string>',
        )
      } finally {
        const admin = await openDatabase(settingsFor(url as string), appFolder)
        await sql`drop database if exists ${sql.id(name)}`.execute(admin)
        await admin.destroy()
      }
    },
  )
}

/** A port nothing listens on (taken from the system, then released). Never 5432. */
function closedPort() {
  return new Promise<number>((done, fail) => {
    const server = createServer()
    server.once('error', fail)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => done(typeof address === 'object' && address ? address.port : 1))
    })
  })
}
