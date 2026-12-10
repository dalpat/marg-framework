import { cpSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, expectTypeOf, test, vi } from 'vitest'
// The starter's generated types add its tables to `DatabaseTables`, so DB.kysely() is typed.
import type { UsersTable } from '../../../starter/database/types.js'
import { migrate } from '../src/cli/database.js'
import { startApp } from '../src/core/index.js'
import {
  DatabaseConnectionError,
  DatabaseManager,
  DB,
  MissingDatabaseError,
} from '../src/db/index.js'

const starter = resolve(import.meta.dirname, '../../../starter')
const quietly = { port: 0, logs: false } as const
let appFolder: string

beforeEach(() => {
  appFolder = join(
    import.meta.dirname,
    `.tmp-dbapp-${process.pid}-${Math.random().toString(36).slice(2)}`,
  )
  cpSync(starter, appFolder, {
    recursive: true,
    filter: (file) => !/node_modules|dist|\.sqlite$/.test(file),
  })
  for (const name of ['DB_CONNECTION', 'DATABASE_URL', 'DB_HOST', 'DB_PORT', 'DB_DATABASE']) {
    vi.stubEnv(name, '')
  }
  vi.stubEnv('APP_ENV', 'local')
  // The starter has sessions (config/session.ts), which need a key; `marg new` writes one to .env.
  vi.stubEnv('APP_KEY', 'base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=')
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(appFolder, { recursive: true, force: true })
})

test('the app connects at start-up; DB.kysely() is the way out, typed from database/types.ts', async () => {
  await migrate({ appFolder, log: () => {} })
  const app = await startApp(join(appFolder, 'bootstrap/app.ts'), quietly)
  try {
    await DB.kysely()
      .insertInto('users')
      .values({ name: 'Asha', email: 'asha@example.com', password: 'secret' })
      .execute()
    const users = await DB.kysely().selectFrom('users').select(['id', 'name']).execute()
    expect(users).toEqual([{ id: 1, name: 'Asha' }])
    expectTypeOf(users).toEqualTypeOf<{ id: number; name: string }[]>()
    expectTypeOf<UsersTable['email']>().toEqualTypeOf<string>()
    const selectWithTypo = () =>
      // @ts-expect-error 'userz' is not a table in database/types.ts
      DB.kysely().selectFrom('userz')
    expect(selectWithTypo).toBeTypeOf('function')

    // The same connection is a Nest provider, for constructor injection.
    expect(app.nest.get(DatabaseManager).settings?.driver).toBe('sqlite')
  } finally {
    await app.close()
  }
  expect(() => DB.kysely()).toThrow('DB is not ready: the app has not started yet.')
})

test('start-up stops with a clear message when the SQLite file is missing', async () => {
  const starting = startApp(join(appFolder, 'bootstrap/app.ts'), quietly)
  await expect(starting).rejects.toThrow(MissingDatabaseError)
  await expect(starting).rejects.toThrow(
    'The SQLite database file database/database.sqlite does not exist yet. Run `marg migrate` to create it.',
  )
})

test('start-up stops with a clear message when the database server is not there', async () => {
  vi.stubEnv('DB_CONNECTION', 'mysql')
  vi.stubEnv('DB_HOST', 'no-such-host.invalid')

  await expect(startApp(join(appFolder, 'bootstrap/app.ts'), quietly)).rejects.toThrow(
    new DatabaseConnectionError(
      "Marg cannot connect to the MySQL database 'marg' at no-such-host.invalid:3306: the host 'no-such-host.invalid' was not found.\n" +
        'Check DB_CONNECTION, DB_HOST in .env.',
    ),
  )
})
