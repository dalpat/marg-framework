import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sql } from 'kysely'
import type { AppCode } from '../core/discovery.js'
import { DatabaseError, MigrationError } from './errors.js'
import { isMigration, type Migration } from './migration.js'
import { type AnyKysely, Schema, tableExists } from './schema.js'
import { runInScope } from './scope.js'
import { type ConnectionSettings, type SqlFamily, sqlFamily } from './settings.js'

/** The table that remembers which migrations ran, and in which batch (like Laravel). */
export const migrationsTable = 'migrations'

/** A file in `database/migrations/`. */
export interface MigrationFile {
  /** The file name without its extension: `2026_12_10_120000_create_posts_table`. */
  readonly name: string
  readonly path: string
  /** @internal The migration itself, when it does not come from the file (tests). */
  readonly migration?: Migration
}

/** One line of `marg migrate:status`. */
export interface MigrationStatus {
  readonly name: string
  /** The batch it ran in; `undefined` when it has not run yet. */
  readonly batch: number | undefined
  /** It ran, but its file is gone. */
  readonly fileMissing: boolean
}

/** Called after each migration that ran or rolled back, with its time in milliseconds. */
export type MigrationReporter = (name: string, milliseconds: number) => void

/**
 * The migration files of the app, sorted by name (so by the date at the start of the name).
 * `code` decides which: the `.ts` source, or the compiled `.js` in `dist/` (production).
 */
export function findMigrationFiles(code: AppCode): MigrationFile[] {
  const folder = join(code.directory, 'database', 'migrations')
  if (!existsSync(folder)) return []
  return readdirSync(folder)
    .filter((file) => file.endsWith(code.extension) && !file.endsWith(`.d${code.extension}`))
    .map((file) => ({ name: file.slice(0, -code.extension.length), path: join(folder, file) }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

interface MigrationRow {
  migration: string
  batch: number
}

/**
 * Runs and rolls back migrations. Two servers can't migrate at once: PostgreSQL and MySQL use a
 * database lock, SQLite an exclusive transaction around the whole run. Each migration runs in
 * its own transaction on PostgreSQL (a savepoint on SQLite), so a migration that fails leaves
 * nothing behind. MySQL and MariaDB can't undo table changes (they commit each one at once).
 */
export class Migrator {
  private readonly family: SqlFamily

  constructor(
    private readonly db: AnyKysely,
    private readonly settings: ConnectionSettings,
    private readonly files: readonly MigrationFile[],
  ) {
    this.family = sqlFamily(settings.driver)
  }

  /** Every migration file and whether it ran, plus migrations that ran but whose file is gone. */
  async status(): Promise<MigrationStatus[]> {
    const rows = (await tableExists(this.db, this.family, migrationsTable))
      ? await this.ranMigrations(this.db)
      : []
    const batches = new Map(rows.map((row) => [row.migration, row.batch]))
    const files = new Set(this.files.map((file) => file.name))
    return [
      ...this.files.map((file) => ({
        name: file.name,
        batch: batches.get(file.name),
        fileMissing: false,
      })),
      ...rows
        .filter((row) => !files.has(row.migration))
        .map((row) => ({ name: row.migration, batch: row.batch, fileMissing: true })),
    ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }

  /** Runs the migrations that have not run yet, as one new batch. Returns their names. */
  async migrate(report: MigrationReporter = () => {}): Promise<string[]> {
    return this.locked(async (connection) => {
      await this.createMigrationsTable(connection)
      const rows = await this.ranMigrations(connection)
      const ran = new Set(rows.map((row) => row.migration))
      const pending = this.files.filter((file) => !ran.has(file.name))
      if (pending.length === 0) return []

      // Load every file first, so a broken file stops the run before anything changes.
      const loaded = await Promise.all(
        pending.map(async (file) => ({ file, migration: await loadMigration(file) })),
      )
      const batch = Math.max(0, ...rows.map((row) => row.batch)) + 1
      const done: string[] = []
      for (const { file, migration } of loaded) {
        const started = performance.now()
        await this.inTransaction(connection, file.name, 'up', async () => {
          await this.runStep(migration, 'up', connection, file.name)
          await connection
            .insertInto(migrationsTable)
            .values({ migration: file.name, batch })
            .execute()
        })
        done.push(file.name)
        report(file.name, performance.now() - started)
      }
      return done
    })
  }

  /**
   * Undoes the last batch (with `steps`: the last `steps` migrations), newest first, with each
   * migration's `down`. Returns the names that rolled back.
   */
  async rollback(
    options: { steps?: number; onMissingFile?: (name: string) => void } = {},
    report: MigrationReporter = () => {},
  ): Promise<string[]> {
    return this.locked(async (connection) => {
      if (!(await tableExists(connection, this.family, migrationsTable))) return []
      const rows = await this.ranMigrations(connection)
      const newestFirst = [...rows].sort((a, b) =>
        b.batch !== a.batch ? b.batch - a.batch : b.migration < a.migration ? -1 : 1,
      )
      const lastBatch = newestFirst[0]?.batch
      const toUndo =
        options.steps === undefined
          ? newestFirst.filter((row) => row.batch === lastBatch)
          : newestFirst.slice(0, options.steps)

      const done: string[] = []
      for (const row of toUndo) {
        const file = this.files.find((candidate) => candidate.name === row.migration)
        if (file === undefined) {
          // Like Laravel: say so, and go on with the others.
          options.onMissingFile?.(row.migration)
          continue
        }
        const migration = await loadMigration(file)
        const started = performance.now()
        await this.inTransaction(connection, file.name, 'down', async () => {
          await this.runStep(migration, 'down', connection, row.migration)
          await connection
            .deleteFrom(migrationsTable)
            .where('migration', '=', row.migration)
            .execute()
        })
        done.push(row.migration)
        report(row.migration, performance.now() - started)
      }
      return done
    })
  }

  /** Drops every table (for `marg migrate:fresh`). Returns the dropped table names. */
  async dropAllTables(): Promise<string[]> {
    return this.locked(async (connection) => {
      const tables = await allTables(connection, this.family)
      if (tables.length === 0) return []
      if (this.family === 'pgsql') {
        await sql`drop table if exists ${sql.join(tables.map((table) => sql.table(table)))} cascade`.execute(
          connection,
        )
      } else if (this.family === 'mysql') {
        await sql`set foreign_key_checks = 0`.execute(connection)
        try {
          for (const table of tables) await connection.schema.dropTable(table).execute()
        } finally {
          await sql`set foreign_key_checks = 1`.execute(connection)
        }
      } else {
        for (const table of tables) await connection.schema.dropTable(table).execute()
      }
      return tables
    })
  }

  /**
   * Runs one side of a migration. Models and `DB` used inside it go to the migration's own
   * connection (and transaction), so data changes are undone with the table changes.
   */
  private async runStep(
    migration: Migration,
    direction: 'up' | 'down',
    connection: AnyKysely,
    name: string,
  ) {
    const schema = new Schema(connection, this.settings.driver)
    await runInScope(
      {
        owner: this.db,
        db: connection,
        inTransaction: this.family !== 'mysql',
        tablesMayChange: true,
      },
      async () => {
        try {
          await migration[direction](schema)
          await schema.settle()
        } catch (error) {
          // `table.uuidd('id')`: JavaScript's message does not say where.
          if (error instanceof TypeError && /is not a function/.test(error.message)) {
            throw new MigrationError(
              `The migration ${name} (${direction}) calls a method that does not exist: ` +
                `${error.message}. Check its name (the guide lists the column types).`,
            )
          }
          throw error
        }
      },
    )
  }

  private async ranMigrations(db: AnyKysely): Promise<MigrationRow[]> {
    const rows = await db
      .selectFrom(migrationsTable)
      .select(['migration', 'batch'])
      .orderBy('id')
      .execute()
    return rows.map((row) => ({ migration: String(row.migration), batch: Number(row.batch) }))
  }

  private async createMigrationsTable(db: AnyKysely) {
    if (await tableExists(db, this.family, migrationsTable)) return
    const schema = new Schema(db, this.settings.driver)
    await schema.create(migrationsTable, (table) => {
      table.id()
      table.string('migration')
      table.integer('batch')
    })
  }

  /**
   * Runs `work` on one connection that holds the migration lock, so a second server waits (or,
   * on MySQL, stops after 60 seconds) instead of running the same migrations.
   */
  private async locked<Result>(work: (connection: AnyKysely) => Promise<Result>): Promise<Result> {
    return this.db.connection().execute(async (connection) => {
      if (this.family === 'pgsql') {
        await sql`select pg_advisory_lock(${sql.lit(advisoryLockKey)})`.execute(connection)
        try {
          return await work(connection)
        } finally {
          await sql`select pg_advisory_unlock(${sql.lit(advisoryLockKey)})`.execute(connection)
        }
      }

      if (this.family === 'mysql') {
        const name = `marg_migrate_${this.settings.driver === 'sqlite' ? '' : this.settings.database}`
        const lock = await sql<{
          locked: number | null
        }>`select get_lock(${name.slice(0, 64)}, 60) as locked`.execute(connection)
        if (Number(lock.rows[0]?.locked) !== 1) {
          throw new DatabaseError(
            'Another process has been running migrations on this database for 60 seconds. ' +
              'Try again when it is done.',
          )
        }
        try {
          return await work(connection)
        } finally {
          await sql`select release_lock(${name.slice(0, 64)})`.execute(connection)
        }
      }

      // SQLite: foreign keys can only be switched off outside a transaction. Table rebuilds need
      // them off; each migration checks them before it is done (see inTransaction).
      const foreignKeys = await sql<{ foreign_keys: number }>`pragma foreign_keys`.execute(
        connection,
      )
      await sql`pragma foreign_keys = off`.execute(connection)
      try {
        try {
          await sql`begin immediate`.execute(connection)
        } catch (error) {
          if ((error as { code?: string }).code === 'SQLITE_BUSY') {
            throw new DatabaseError(
              'Another process is running migrations on this SQLite database. Try again when it is done.',
            )
          }
          throw error
        }
        try {
          return await work(connection)
        } finally {
          // Keep what succeeded: a failed migration already undid its own changes.
          await sql`commit`.execute(connection)
        }
      } finally {
        if (foreignKeys.rows[0]?.foreign_keys === 1) {
          await sql`pragma foreign_keys = on`.execute(connection)
        }
      }
    })
  }

  /** One migration as a unit: all of it, or (on PostgreSQL and SQLite) none of it. */
  private async inTransaction(
    connection: AnyKysely,
    name: string,
    direction: 'up' | 'down',
    work: () => Promise<void>,
  ) {
    if (this.family === 'mysql') {
      await work()
      return
    }
    const [begin, commit, rollback] =
      this.family === 'pgsql'
        ? [sql`begin`, sql`commit`, sql`rollback`]
        : [
            sql`savepoint marg_migration`,
            sql`release marg_migration`,
            sql`rollback to marg_migration`,
          ]
    await begin.execute(connection)
    try {
      await work()
      if (this.family === 'sqlite') await checkForeignKeys(connection, name, direction)
      await commit.execute(connection)
    } catch (error) {
      await rollback.execute(connection)
      if (this.family === 'sqlite') await commit.execute(connection)
      throw error
    }
  }
}

/** Any 64-bit number works; the same one for every Marg app (Kysely uses one too). */
const advisoryLockKey = 7_316_022_412_055_731

/** Imports a migration file and checks that it exports a migration. @internal */
export async function loadMigration(file: MigrationFile): Promise<Migration> {
  if (file.migration !== undefined) return file.migration
  let exports: { default?: unknown }
  try {
    // The file's time and size in the URL: a process that loads it again after it changed (a
    // test, a long-running tool) gets the new version, not the one Node already loaded.
    const { mtimeMs, size } = statSync(file.path)
    exports = await import(`${pathToFileURL(file.path).href}?version=${mtimeMs}-${size}`)
  } catch (error) {
    const code = (error as { code?: string }).code
    const hint =
      code === 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX'
        ? ' Node runs migrations from the TypeScript source and only removes types: avoid enums, ' +
          'namespaces and constructor parameter properties in migration files.'
        : ''
    throw new MigrationError(
      `The migration ${file.name} could not be loaded: ${(error as Error).message}${hint}`,
      { cause: error },
    )
  }
  if (!isMigration(exports.default)) {
    throw new MigrationError(
      `The migration ${file.name} must end with \`export default migration({ up, down })\` (from 'marg/db').`,
    )
  }
  return exports.default
}

/** SQLite: rows that point to rows that are not there stop the migration (it is undone). */
async function checkForeignKeys(connection: AnyKysely, name: string, direction: 'up' | 'down') {
  const { rows } = await sql<{
    table: string
    parent: string
  }>`select "table", parent from pragma_foreign_key_check`.execute(connection)
  const first = rows[0]
  if (first === undefined) return
  throw new MigrationError(
    `The migration ${name} (${direction}) leaves ${rows.length} row(s) in '${first.table}' that ` +
      `point to missing rows in '${first.parent}' (foreign key check). The migration was undone.`,
  )
}

/** Every table of the app's database (the current schema on PostgreSQL). */
async function allTables(db: AnyKysely, family: SqlFamily): Promise<string[]> {
  const query =
    family === 'sqlite'
      ? sql<{
          name: string
        }>`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`
      : family === 'pgsql'
        ? sql<{
            name: string
          }>`select tablename as name from pg_tables where schemaname = current_schema() order by tablename`
        : sql<{
            name: string
          }>`select table_name as name from information_schema.tables where table_schema = database() and table_type = 'BASE TABLE' order by table_name`
  return (await query.execute(db)).rows.map((row) => row.name)
}
