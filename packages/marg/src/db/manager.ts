import type { ControlledTransaction, Kysely } from 'kysely'
import { createFacade } from '../core/facade.js'
import type { TableColumns } from './columns.js'
import type { OpenOptions } from './connect.js'
import { DatabaseConfigError } from './errors.js'
import type { AnyKysely } from './schema.js'
import { currentScope, runInScope } from './scope.js'
import { type ConnectionSettings, type SqlFamily, sqlFamily } from './settings.js'

/**
 * The app's tables, by name. `database/types.ts` (written by `marg db:types`) adds them:
 *
 * ```ts
 * declare module 'marg/db' {
 *   interface DatabaseTables extends DB {}
 * }
 * ```
 */
// biome-ignore lint/suspicious/noEmptyInterface: database/types.ts adds the app's tables.
export interface DatabaseTables {}

/**
 * The columns that models cast, per table: `boolean` (read as `true`/`false`), `date` (a `Date`)
 * or `json` (the parsed value). `database/types.ts` adds them next to the tables.
 */
// biome-ignore lint/suspicious/noEmptyInterface: database/types.ts adds the app's casts.
export interface DatabaseCasts {}

/** `DB.transaction(work, { attempts })`. */
export interface TransactionOptions {
  /**
   * How many times to run `work` when the database stops it because of a deadlock or a
   * conflicting transaction (like Laravel's `attempts`). Other errors are never retried.
   * Default: 1.
   */
  readonly attempts?: number
}

/**
 * The app's database connection. Marg connects at start-up (so a wrong `.env` shows up at once)
 * and closes it when the app stops. Use it through the `DB` facade.
 */
export class DatabaseManager {
  private db: Kysely<DatabaseTables> | undefined
  private closing: Promise<void> | undefined
  private columns: Promise<TableColumns> | undefined
  private replayedColumns: (() => TableColumns) | undefined
  /** `marg/testing`: the test's transaction. Every query goes to it, and it is never committed. */
  private testTransaction: ControlledTransaction<DatabaseTables> | undefined
  /** Gives each savepoint its own name. */
  private savepoints = 0

  /** @internal Use `DatabaseManager.connect()`. */
  constructor(
    /** The connection in use; `undefined` when the app has no `config/database.ts`. */
    readonly settings: ConnectionSettings | undefined,
  ) {}

  /** @internal Connects, and checks the connection with one query. */
  static async connect(settings: ConnectionSettings, appFolder: string, options: OpenOptions = {}) {
    const { openDatabase, checkConnection } = await import('./connect.js')
    const db = await openDatabase(settings, appFolder, options)
    try {
      await checkConnection(db)
    } catch (error) {
      await db.destroy()
      throw error
    }
    return DatabaseManager.using(settings, db)
  }

  /** @internal A manager for a connection that is already open (the CLI's). */
  static using(settings: ConnectionSettings, db: AnyKysely) {
    const manager = new DatabaseManager(settings)
    manager.db = db as Kysely<DatabaseTables>
    return manager
  }

  /**
   * @internal A manager for `marg db:types`' replay of the migrations: there is no database, so
   * queries give no rows, and models see the tables the migrations made so far.
   */
  static replaying(db: AnyKysely, columns: () => TableColumns) {
    const manager = DatabaseManager.using(
      {
        driver: 'sqlite',
        connection: 'replay',
        fromUrl: false,
        file: ':memory:',
        fileName: ':memory:',
        foreignKeys: false,
      },
      db,
    )
    manager.replayedColumns = columns
    return manager
  }

  /**
   * The way out: Kysely itself, typed from `database/types.ts` (the database's own snake_case
   * names). Values are always sent as parameters. Inside `DB.transaction()` it is the transaction.
   *
   * ```ts
   * const posts = await DB.kysely().selectFrom('posts').select(['id', 'title']).execute()
   * ```
   */
  kysely(): Kysely<DatabaseTables> {
    const root = this.root()
    return (currentScope(root)?.db ?? this.testTransaction ?? root) as Kysely<DatabaseTables>
  }

  /**
   * Runs `work` in a transaction. Everything inside uses it, with no `trx` to pass around: models,
   * `DB.kysely()` and code in other files. If `work` throws, every change is undone and the error
   * comes out of `DB.transaction()`. A transaction inside a transaction becomes a savepoint, so
   * only the inner part is undone when it throws.
   *
   * ```ts
   * await DB.transaction(async () => {
   *   const post = await Post.create({ title: 'Hello' })
   *   await post.tags().attach([1, 2])
   * })
   * ```
   */
  async transaction<Result>(
    work: () => Promise<Result>,
    options: TransactionOptions = {},
  ): Promise<Result> {
    const root = this.root()
    const scope = currentScope(root)
    if (scope?.inTransaction) return this.savepoint(scope.db, work)
    // In a test, the test's transaction is open: this one becomes a savepoint in it.
    const testTransaction = this.testTransaction
    if (testTransaction !== undefined) {
      return runInScope(
        { owner: root, db: testTransaction, inTransaction: true, tablesMayChange: false },
        () => this.savepoint(testTransaction, work),
      )
    }

    const attempts = options.attempts ?? 1
    if (!Number.isInteger(attempts) || attempts < 1) {
      throw new TypeError(`attempts must be a whole number of 1 or more, got ${attempts}.`)
    }
    const { sql } = await import('kysely')
    const base = scope?.db ?? root
    for (let attempt = 1; ; attempt += 1) {
      const transaction = await base.startTransaction().execute()
      let result: Result
      try {
        result = await runInScope(
          {
            owner: root,
            db: transaction,
            inTransaction: true,
            tablesMayChange: scope?.tablesMayChange ?? false,
          },
          work,
        )
      } catch (error) {
        await transaction.rollback().execute()
        if (attempt < attempts && isConcurrencyError(error)) continue
        throw error
      }
      try {
        await transaction.commit().execute()
      } catch (error) {
        // SQLite keeps the transaction open when COMMIT fails (the database is busy).
        await sql`rollback`.execute(transaction).catch(() => {})
        if (attempt < attempts && isConcurrencyError(error)) continue
        throw error
      }
      return result
    }
  }

  /** The SQL family of the connection: `sqlite`, `pgsql` or `mysql` (MariaDB too). @internal */
  family(): SqlFamily {
    this.root()
    return sqlFamily((this.settings as ConnectionSettings).driver)
  }

  /**
   * Every table and its columns. Read once (one query), the first time a model needs them; read
   * again when a table is not found (a migration added it since). @internal
   */
  async tableColumns(options: { reload?: boolean } = {}): Promise<TableColumns> {
    const root = this.root()
    if (this.replayedColumns !== undefined) return this.replayedColumns()
    const scope = currentScope(root)
    const { readColumns } = await import('./columns.js')
    // Inside a scope the query must use the scope's connection: SQLite has only one.
    if (scope?.tablesMayChange) return readColumns(scope.db, this.family())
    if (this.columns === undefined || options.reload === true) {
      const reading = readColumns(scope?.db ?? this.testTransaction ?? root, this.family())
      this.columns = reading
      reading.catch(() => {
        if (this.columns === reading) this.columns = undefined
      })
    }
    return this.columns
  }

  /**
   * `marg/testing`: opens the test's transaction. Until `rollBackTestTransaction()`, every query
   * goes to it (from the test and from requests alike), and `DB.transaction()` makes savepoints.
   * @internal
   */
  async beginTestTransaction(): Promise<void> {
    if (this.testTransaction !== undefined) throw new Error('A test transaction is already open.')
    this.testTransaction = await this.root().startTransaction().execute()
  }

  /** `marg/testing`: undoes everything the test wrote. @internal */
  async rollBackTestTransaction(): Promise<void> {
    const transaction = this.testTransaction
    if (transaction === undefined) return
    this.testTransaction = undefined
    this.columns = undefined
    await transaction.rollback().execute()
  }

  /** Closes the connection. Marg does this when the app stops. */
  close(): Promise<void> {
    if (this.closing === undefined) {
      const db = this.db
      this.closing = this.rollBackTestTransaction()
        .catch(() => {})
        .then(() => {
          this.db = undefined
          return db?.destroy()
        })
    }
    return this.closing
  }

  /** @internal Nest calls this when the app stops. */
  async onApplicationShutdown() {
    await this.close()
  }

  private root(): AnyKysely {
    if (this.db === undefined) {
      throw this.settings === undefined
        ? new DatabaseConfigError([
            'The app has no config/database.ts, so it has no database. Add it (a new app has ' +
              "one), and list it in config/index.ts: export { default as database } from './database.js'",
          ])
        : new Error('The database connection is closed: the app has stopped.')
    }
    return this.db
  }

  private async savepoint<Result>(db: AnyKysely, work: () => Promise<Result>): Promise<Result> {
    const { sql } = await import('kysely')
    // A name of its own (MySQL replaces a savepoint of the same name).
    this.savepoints += 1
    const name = sql.id(`marg_savepoint_${this.savepoints}`)
    await sql`savepoint ${name}`.execute(db)
    let result: Result
    try {
      result = await work()
    } catch (error) {
      await sql`rollback to savepoint ${name}`.execute(db)
      await sql`release savepoint ${name}`.execute(db)
      throw error
    }
    await sql`release savepoint ${name}`.execute(db)
    return result
  }
}

/**
 * A deadlock or a conflict between transactions: trying again can work. PostgreSQL 40001/40P01,
 * MySQL 1213/1205, SQLite "busy" (another process writes).
 */
function isConcurrencyError(error: unknown): boolean {
  const { code, errno } = (error ?? {}) as { code?: unknown; errno?: unknown }
  return (
    code === '40001' ||
    code === '40P01' ||
    code === 'ER_LOCK_DEADLOCK' ||
    code === 'ER_LOCK_WAIT_TIMEOUT' ||
    errno === 1213 ||
    errno === 1205 ||
    code === 'SQLITE_BUSY'
  )
}

/**
 * The database, like Laravel's `DB` facade.
 *
 * ```ts
 * import { DB } from 'marg/db'
 *
 * await DB.transaction(async () => {
 *   await Post.create({ title: 'Hello' })
 * })
 * const rows = await DB.kysely().selectFrom('posts').select(['id', 'title']).execute()
 * ```
 */
export const DB: DatabaseManager = createFacade<DatabaseManager>('DB', DatabaseManager)
