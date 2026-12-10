import type { Kysely } from 'kysely'
import { createFacade } from '../core/facade.js'
import { DatabaseConfigError } from './errors.js'
import type { ConnectionSettings } from './settings.js'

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
 * The app's database connection. Marg connects at start-up (so a wrong `.env` shows up at once)
 * and closes it when the app stops. Use it through the `DB` facade.
 */
export class DatabaseManager {
  private db: Kysely<DatabaseTables> | undefined
  private closing: Promise<void> | undefined

  /** @internal Use `DatabaseManager.connect()`. */
  constructor(
    /** The connection in use; `undefined` when the app has no `config/database.ts`. */
    readonly settings: ConnectionSettings | undefined,
  ) {}

  /** @internal Connects, and checks the connection with one query. */
  static async connect(settings: ConnectionSettings, appFolder: string) {
    const { openDatabase, checkConnection } = await import('./connect.js')
    const manager = new DatabaseManager(settings)
    const db = await openDatabase(settings, appFolder)
    try {
      await checkConnection(db)
    } catch (error) {
      await db.destroy()
      throw error
    }
    manager.db = db as Kysely<DatabaseTables>
    return manager
  }

  /**
   * The way out: Kysely itself, typed from `database/types.ts` (the database's own snake_case
   * names). Values are always sent as parameters.
   *
   * ```ts
   * const posts = await DB.kysely().selectFrom('posts').select(['id', 'title']).execute()
   * ```
   */
  kysely(): Kysely<DatabaseTables> {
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

  /** Closes the connection. Marg does this when the app stops. */
  close(): Promise<void> {
    if (this.closing === undefined) {
      const db = this.db
      this.db = undefined
      this.closing = db === undefined ? Promise.resolve() : db.destroy()
    }
    return this.closing
  }

  /** @internal Nest calls this when the app stops. */
  async onApplicationShutdown() {
    await this.close()
  }
}

/**
 * The database, like Laravel's `DB` facade.
 *
 * ```ts
 * import { DB } from 'marg/db'
 *
 * const rows = await DB.kysely().selectFrom('posts').select(['id', 'title']).execute()
 * ```
 */
export const DB: DatabaseManager = createFacade<DatabaseManager>('DB', DatabaseManager)
