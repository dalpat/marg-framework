/**
 * Helpers for the database tests. SQLite always runs; PostgreSQL and MySQL run when their URL is
 * given (see README: `docker compose up -d`):
 *
 *   MARG_TEST_PGSQL_URL=postgres://marg:secret@127.0.0.1:55432/marg_test
 *   MARG_TEST_MYSQL_URL=mysql://root:secret@127.0.0.1:53306/marg_test
 */
import {
  DummyDriver,
  Kysely,
  MysqlAdapter,
  MysqlIntrospector,
  MysqlQueryCompiler,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
} from 'kysely'
import { checkConnection, openDatabase } from '../src/db/connect.js'
import type { Migration } from '../src/db/migration.js'
import { Migrator } from '../src/db/migrator.js'
import { type AnyKysely, Schema } from '../src/db/schema.js'
import {
  type ConnectionSettings,
  type DatabaseDriver,
  readConnectionSettings,
  type SqlFamily,
} from '../src/db/settings.js'

export interface TestDatabase {
  readonly driver: DatabaseDriver
  readonly url: string
}

/** SQLite (in memory), plus PostgreSQL and MySQL when their URLs are set. */
export function testDatabases(): TestDatabase[] {
  const databases: TestDatabase[] = [{ driver: 'sqlite', url: 'sqlite::memory:' }]
  const pgsql = process.env.MARG_TEST_PGSQL_URL
  const mysql = process.env.MARG_TEST_MYSQL_URL
  if (pgsql) databases.push({ driver: 'pgsql', url: pgsql })
  if (mysql) databases.push({ driver: 'mysql', url: mysql })
  return databases
}

/** Settings for a test database URL (the same path the app takes for `DATABASE_URL`). */
export function settingsFor(url: string, appFolder = import.meta.dirname): ConnectionSettings {
  return readConnectionSettings(
    { default: 'test', connections: { test: { driver: 'sqlite', url } } },
    appFolder,
  )
}

/** Opens a test database with no tables in it. */
export async function openEmptyDatabase(database: TestDatabase) {
  const settings = settingsFor(database.url)
  const db = await openDatabase(settings, import.meta.dirname)
  await checkConnection(db)
  await new Migrator(db, settings, []).dropAllTables()
  return { db, settings }
}

/** Runs migrations given as objects (not files), as one batch. */
export function migrator(
  db: AnyKysely,
  settings: ConnectionSettings,
  migrations: Readonly<Record<string, Migration>>,
) {
  const files = Object.entries(migrations).map(([name, migration]) => ({
    name,
    path: `${name}.ts`,
    migration,
  }))
  return new Migrator(db, settings, files)
}

/** A Schema whose SQL is recorded instead of run, for one SQL family. */
export function recordingSchema(family: SqlFamily) {
  const statements: string[] = []
  const parts = {
    pgsql: [PostgresAdapter, PostgresQueryCompiler, PostgresIntrospector],
    mysql: [MysqlAdapter, MysqlQueryCompiler, MysqlIntrospector],
    sqlite: [SqliteAdapter, SqliteQueryCompiler, SqliteIntrospector],
  } as const
  const [Adapter, Compiler, Introspector] = parts[family]
  const db = new Kysely<object>({
    dialect: {
      createAdapter: () => new Adapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (kysely) => new Introspector(kysely),
      createQueryCompiler: () => new Compiler(),
    },
    log: (event) => {
      statements.push(event.query.sql)
    },
  })
  const driver: DatabaseDriver = family
  return { schema: new Schema(db, driver), statements }
}
