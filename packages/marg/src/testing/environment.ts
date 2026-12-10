/**
 * Where a test app comes from, and what it runs on: the test settings (`.env.testing`, like
 * Laravel's), and the test database (SQLite in memory, or one copy per Vitest worker for
 * PostgreSQL and MySQL), migrated once per worker.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseEnv } from 'node:util'
import { generateAppKey } from '../auth/app-key.js'
import { CacheManager } from '../cache/repository.js'
import { appCodeToken } from '../core/app-code.js'
import { loadEnvFile } from '../core/app-folder.js'
import { type LoadedConfig, loadedConfigToken } from '../core/config.js'
import type { AppCode } from '../core/discovery.js'
import { currentFacadeRoot, startFacadeRoot, stopFacadeRoot } from '../core/facade.js'
import type { TestingStart } from '../core/start-app.js'
import { checkConnection, createDatabase, openDatabase } from '../db/connect.js'
import { MissingDatabaseError } from '../db/errors.js'
import { DatabaseManager } from '../db/manager.js'
import { findMigrationFiles, Migrator } from '../db/migrator.js'
import type { AnyKysely } from '../db/schema.js'
import type { ConnectionSettings } from '../db/settings.js'

/** Test settings, like Laravel's phpunit.xml: used unless the environment or `.env.testing` sets them. */
const testDefaults: Readonly<Record<string, string>> = {
  APP_ENV: 'testing',
  CACHE_STORE: 'memory',
  SESSION_DRIVER: 'memory',
  // Fast password hashes (Laravel's phpunit.xml does the same).
  BCRYPT_ROUNDS: '4',
}

/** The app folder of a test file: the nearest folder above it with `bootstrap/app.ts`. */
export function findTestAppFolder(testFile: string): string {
  for (let folder = dirname(testFile); ; folder = dirname(folder)) {
    if (existsSync(join(folder, 'bootstrap', 'app.ts'))) return folder
    if (dirname(folder) === folder) break
  }
  if (existsSync(join(process.cwd(), 'bootstrap', 'app.ts'))) return process.cwd()
  throw new Error(
    `marg/testing cannot find the app of ${testFile}: no folder above it has bootstrap/app.ts. ` +
      "Set it in the test file: test.override({ appFolder: '/path/to/app' })",
  )
}

/** The environment variables set before Marg changed anything (the real ones). */
let realVariables: ReadonlySet<string> | undefined
/** The `APP_KEY` of the tests, when neither the environment nor `.env.testing` has one. */
let testKey: string | undefined

/**
 * Prepares `process.env` for the app's tests, once per Vitest worker: `.env.testing` when the app
 * has one (instead of `.env`, like Laravel), then the test defaults, then `.env`. Real
 * environment variables always win.
 */
export function prepareEnvironment(appFolder: string) {
  realVariables ??= new Set(Object.keys(process.env))
  const testingFile = join(appFolder, '.env.testing')
  const testingValues = existsSync(testingFile) ? parseEnv(readFileSync(testingFile, 'utf8')) : {}
  for (const [name, value] of Object.entries(testingValues)) {
    if (!realVariables.has(name) && value !== undefined) process.env[name] = value
  }
  for (const [name, value] of Object.entries(testDefaults)) {
    if (!realVariables.has(name) && !(name in testingValues)) process.env[name] = value
  }
  // Sessions need a key, and CI has no .env: one per run is fine, nothing outlives the tests.
  if (!realVariables.has('APP_KEY') && !testingValues.APP_KEY) {
    testKey ??= generateAppKey()
    process.env.APP_KEY = testKey
  }
  const skipEnvFile = existsSync(testingFile)
  if (!skipEnvFile) loadEnvFile(appFolder)
  return {
    skipEnvFile,
    // Quiet, unless LOG_LEVEL is set for the tests (`LOG_LEVEL=debug marg test`, or .env.testing).
    quietLogs: !realVariables.has('LOG_LEVEL') && testingValues.LOG_LEVEL === undefined,
  }
}

interface TestDatabase {
  readonly settings: ConnectionSettings
  readonly sqliteImage?: Buffer
}

/** Test databases, by the app's connection: made and migrated once per worker. */
const databases = new Map<string, Promise<TestDatabase>>()

/** What `startApp` uses for a test (`TestingStart`). */
export function testingStart(
  code: AppCode,
  appFolder: string,
  environment: { skipEnvFile: boolean; quietLogs: boolean },
): TestingStart {
  return {
    ...environment,
    database: (settings) => {
      const key = JSON.stringify([code.directory, settings])
      let database = databases.get(key)
      if (database === undefined) {
        // The app's root is the current one: `startApp` bound the config already.
        const config = currentFacadeRoot()?.boundValue(loadedConfigToken) as LoadedConfig
        database = makeTestDatabase(code, appFolder, config, settings)
        databases.set(key, database)
        database.catch(() => databases.delete(key))
      }
      return database
    },
  }
}

async function makeTestDatabase(
  code: AppCode,
  appFolder: string,
  config: LoadedConfig,
  settings: ConnectionSettings,
): Promise<TestDatabase> {
  if (settings.driver === 'sqlite') {
    // SQLite: migrate a database in memory once, then each test starts from a copy of it.
    const memory: ConnectionSettings = { ...settings, file: ':memory:', fileName: ':memory:' }
    let opened: { serialize(): Buffer } | undefined
    const db = await openDatabase(memory, appFolder, {
      onSqliteOpen: (database) => {
        opened = database
      },
    })
    try {
      await checkConnection(db)
      await migrate(db, memory, code, appFolder, config)
      return { settings: memory, sqliteImage: (opened as { serialize(): Buffer }).serialize() }
    } finally {
      await db.destroy()
    }
  }

  // PostgreSQL and MySQL: a database per Vitest worker (`marg_test_1`, …), so workers run side by
  // side. It is migrated again only when the migration files changed.
  const worker = process.env.VITEST_POOL_ID ?? '1'
  const test: ConnectionSettings = { ...settings, database: `${settings.database}_test_${worker}` }
  let db: AnyKysely
  try {
    db = await openChecked(test, appFolder)
  } catch (error) {
    if (!(error instanceof MissingDatabaseError)) throw error
    await createDatabase(test, appFolder)
    db = await openChecked(test, appFolder)
  }
  try {
    const fingerprint = migrationsFingerprint(code)
    if ((await readFingerprint(db)) !== fingerprint) {
      await new Migrator(db, test, []).dropAllTables()
      await migrate(db, test, code, appFolder, config)
      await db.schema.createTable(stateTable).addColumn('fingerprint', 'varchar(64)').execute()
      await db.insertInto(stateTable).values({ fingerprint }).execute()
    }
  } finally {
    await db.destroy()
  }
  return { settings: test }
}

/** Remembers which migrations a test database has (by their content). */
const stateTable = 'marg_test_state'

async function openChecked(settings: ConnectionSettings, appFolder: string) {
  const db = await openDatabase(settings, appFolder)
  try {
    await checkConnection(db)
  } catch (error) {
    await db.destroy()
    throw error
  }
  return db
}

async function readFingerprint(db: AnyKysely): Promise<string | undefined> {
  try {
    const row = await db.selectFrom(stateTable).select('fingerprint').executeTakeFirst()
    return row?.fingerprint as string | undefined
  } catch {
    return undefined
  }
}

/** A hash of the migration files (names and content): it changes when a migration changes. */
function migrationsFingerprint(code: AppCode) {
  const hash = createHash('sha256')
  for (const file of findMigrationFiles(code)) {
    hash.update(file.name).update('\0').update(readFileSync(file.path)).update('\0')
  }
  return hash.digest('hex')
}

/** Runs the app's migrations. Models and `DB` in them use this connection (like `marg migrate`). */
async function migrate(
  db: AnyKysely,
  settings: ConnectionSettings,
  code: AppCode,
  appFolder: string,
  config: LoadedConfig,
) {
  const facades = startFacadeRoot()
  const database = DatabaseManager.using(settings, db)
  const cache = new CacheManager(config.cache, database, appFolder)
  facades.bind(loadedConfigToken, config)
  facades.bind(appCodeToken, code)
  facades.bind(DatabaseManager, database)
  facades.bind(CacheManager, cache)
  try {
    await new Migrator(db, settings, findMigrationFiles(code)).migrate()
  } finally {
    stopFacadeRoot(facades)
    await cache.close()
  }
}
