import { createHash } from 'node:crypto'
import type { DatabaseManager } from '../db/manager.js'
import type { AnyKysely } from '../db/schema.js'
import { type CacheStore, now, wholeNumber } from './store.js'

/** Laravel's "forever" for the database store: ten years (the column holds whole seconds). */
const foreverSeconds = 315_360_000

export interface DatabaseStoreOptions {
  /** The cache table. Default: `cache`. */
  readonly table?: string
  /** The locks table. Default: `cache_locks`. */
  readonly lockTable?: string
  /** One write in this many also deletes expired rows (Laravel's lottery). 0: never. Default 100. */
  readonly pruneEvery?: number
}

/**
 * Keeps the cache in the `cache` table and locks in `cache_locks` (`CACHE_STORE=database`, the
 * default), so every process of the app shares them. Writes that must not race (`add`,
 * `increment`, locks) are single SQL statements that only apply when the row is as expected.
 */
export class DatabaseStore implements CacheStore {
  readonly name = 'database'
  private readonly table: string
  private readonly lockTable: string
  private readonly pruneEvery: number

  constructor(
    private readonly database: DatabaseManager,
    options: DatabaseStoreOptions = {},
  ) {
    this.table = options.table ?? 'cache'
    this.lockTable = options.lockTable ?? 'cache_locks'
    this.pruneEvery = options.pruneEvery ?? 100
  }

  /** Inside `DB.transaction()` this is the transaction (SQLite has only one connection). */
  private db() {
    return this.database.kysely() as unknown as AnyKysely
  }

  async get(key: string) {
    const rowKey = this.rowKey(key)
    const row = await this.db()
      .selectFrom(this.table)
      .select(['value', 'expiration'])
      .where('key', '=', rowKey)
      .executeTakeFirst()
    if (row === undefined) return undefined
    if (Number(row.expiration) <= seconds()) {
      // Expired: delete it now (only if no one wrote a new value meanwhile).
      await this.db()
        .deleteFrom(this.table)
        .where('key', '=', rowKey)
        .where('expiration', '<=', seconds())
        .execute()
      return undefined
    }
    return String(row.value)
  }

  async many(keys: readonly string[]) {
    if (keys.length === 0) return []
    const rows = await this.db()
      .selectFrom(this.table)
      .select(['key', 'value', 'expiration'])
      .where(
        'key',
        'in',
        keys.map((key) => this.rowKey(key)),
      )
      .execute()
    const time = seconds()
    const found = new Map(
      rows
        .filter((row) => Number(row.expiration) > time)
        .map((row) => [String(row.key), String(row.value)]),
    )
    return keys.map((key) => found.get(this.rowKey(key)))
  }

  async put(key: string, value: string, lifetime: number | undefined) {
    const row = { key: this.rowKey(key), value, expiration: expiration(lifetime) }
    const insert = this.db().insertInto(this.table).values(row)
    await (this.database.family() === 'mysql'
      ? insert.onDuplicateKeyUpdate({ value: row.value, expiration: row.expiration })
      : insert.onConflict((conflict) =>
          conflict.column('key').doUpdateSet({ value: row.value, expiration: row.expiration }),
        )
    ).execute()
    await this.maybePrune()
  }

  async putMany(entries: readonly (readonly [string, string])[], lifetime: number | undefined) {
    for (const [key, value] of entries) await this.put(key, value, lifetime)
  }

  async add(key: string, value: string, lifetime: number | undefined) {
    const rowKey = this.rowKey(key)
    const row = { key: rowKey, value, expiration: expiration(lifetime) }
    if (await this.insertIfMissing(this.table, row)) return true
    // The row is there: take it over only when it has expired (one statement, so only one wins).
    const result = await this.db()
      .updateTable(this.table)
      .set({ value: row.value, expiration: row.expiration })
      .where('key', '=', rowKey)
      .where('expiration', '<=', seconds())
      .executeTakeFirst()
    await this.maybePrune()
    return Number(result.numUpdatedRows) >= 1
  }

  async increment(key: string, by: number) {
    const rowKey = this.rowKey(key)
    // MySQL: inside a transaction (REPEATABLE READ) a plain read sees the transaction's snapshot,
    // so after another connection's change it would read the old row forever. A locking read
    // (`for update`) reads the newest row, and holds it until the transaction ends.
    const locking = this.database.family() === 'mysql'
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const select = this.db()
        .selectFrom(this.table)
        .select(['value', 'expiration'])
        .where('key', '=', rowKey)
      const row = await (locking ? select.forUpdate() : select).executeTakeFirst()
      if (row === undefined) {
        const inserted = await this.insertIfMissing(this.table, {
          key: rowKey,
          value: String(by),
          expiration: expiration(undefined),
        })
        if (inserted) return by
        continue // another request added it first: read it again
      }
      const oldValue = String(row.value)
      const oldExpiration = Number(row.expiration)
      const expired = oldExpiration <= seconds()
      const value = (expired ? 0 : wholeNumber(key, oldValue)) + by
      // Only applies when the row is still as it was read, so no increment is ever lost.
      const result = await this.db()
        .updateTable(this.table)
        .set({ value: String(value), expiration: expired ? expiration(undefined) : oldExpiration })
        .where('key', '=', rowKey)
        .where('value', '=', oldValue)
        .where('expiration', '=', oldExpiration)
        .executeTakeFirst()
      if (Number(result.numUpdatedRows) === 1) return value
    }
    throw new Error(`Cache: too many requests changed '${key}' at the same time.`)
  }

  async forget(key: string) {
    const result = await this.db()
      .deleteFrom(this.table)
      .where('key', '=', this.rowKey(key))
      .executeTakeFirst()
    return Number(result.numDeletedRows) > 0
  }

  async flush() {
    await this.db().deleteFrom(this.table).execute()
    await this.db().deleteFrom(this.lockTable).execute()
  }

  async prune() {
    const time = seconds()
    const items = await this.db()
      .deleteFrom(this.table)
      .where('expiration', '<=', time)
      .executeTakeFirst()
    const locks = await this.db()
      .deleteFrom(this.lockTable)
      .where('expiration', '<=', time)
      .executeTakeFirst()
    return Number(items.numDeletedRows) + Number(locks.numDeletedRows)
  }

  async acquireLock(name: string, owner: string, lifetime: number) {
    const key = this.rowKey(name)
    const row = { key, owner, expiration: expiration(lifetime) }
    if (await this.insertIfMissing(this.lockTable, row)) return true
    // Taken: take it over only when it has expired (one statement, so only one wins). Never
    // again for the same owner: a shared `Lock` object must not run twice at once, and
    // `restoreLock(name, owner).acquire()` must not shorten the holder's lock.
    const result = await this.db()
      .updateTable(this.lockTable)
      .set({ owner, expiration: row.expiration })
      .where('key', '=', key)
      .where('expiration', '<=', seconds())
      .executeTakeFirst()
    return Number(result.numUpdatedRows) >= 1
  }

  async releaseLock(name: string, owner: string) {
    const result = await this.db()
      .deleteFrom(this.lockTable)
      .where('key', '=', this.rowKey(name))
      .where('owner', '=', owner)
      .executeTakeFirst()
    return Number(result.numDeletedRows) > 0
  }

  async forceReleaseLock(name: string) {
    await this.db().deleteFrom(this.lockTable).where('key', '=', this.rowKey(name)).execute()
  }

  async lockOwner(name: string) {
    const row = await this.db()
      .selectFrom(this.lockTable)
      .select(['owner', 'expiration'])
      .where('key', '=', this.rowKey(name))
      .executeTakeFirst()
    return row === undefined || Number(row.expiration) <= seconds() ? undefined : String(row.owner)
  }

  /** The connection belongs to the app (`DB`), which closes it. */
  async close() {}

  /** Inserts the row unless the key is taken; never fails (so a transaction stays usable). */
  private async insertIfMissing(table: string, row: Record<string, unknown>) {
    const insert = this.db().insertInto(table).values(row)
    if (this.database.family() !== 'mysql') {
      const result = await insert
        .onConflict((conflict) => conflict.column('key').doNothing())
        .executeTakeFirst()
      return Number(result.numInsertedOrUpdatedRows ?? 0) === 1
    }
    // MySQL: a failed statement leaves the transaction usable, so a duplicate key can just fail
    // (`insert ignore` would also hide real errors, like a value that is too long).
    try {
      await insert.execute()
      return true
    } catch (error) {
      const { code, errno } = (error ?? {}) as { code?: unknown; errno?: unknown }
      if (code === 'ER_DUP_ENTRY' || errno === 1062) return false
      throw error
    }
  }

  /** Now and then (one write in `pruneEvery`), delete expired rows, like Laravel's lottery. */
  private async maybePrune() {
    if (this.pruneEvery > 0 && Math.random() * this.pruneEvery < 1) await this.prune()
  }

  /** The row's key (hashed when it is too long for the column). */
  private rowKey(key: string) {
    return key.length <= 255 ? key : `sha256:${createHash('sha256').update(key).digest('hex')}`
  }
}

/** Unix time in whole seconds, as the `expiration` column holds it. */
function seconds() {
  return Math.floor(now())
}

/** The `expiration` of a new row: whole seconds, rounded up; forever is ten years. */
function expiration(lifetime: number | undefined) {
  return seconds() + Math.ceil(lifetime ?? foreverSeconds)
}
