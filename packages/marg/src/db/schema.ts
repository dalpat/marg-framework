import { type CreateTableBuilder, type Kysely, sql } from 'kysely'
import { Blueprint, type ColumnState, type TableCommand } from './blueprint.js'
import { MigrationError } from './errors.js'
import { columnModifiers, columnType, defaultValue, foreignKeyActions } from './grammar.js'
import { type DatabaseDriver, type SqlFamily, sqlFamily } from './settings.js'
import { alterSqliteTable } from './sqlite-table.js'

/**
 * Kysely without table types: the schema builder and the migrator work on any table.
 * @internal
 */
// biome-ignore lint/suspicious/noExplicitAny: schema changes are not tied to the app's tables.
export type AnyKysely = Kysely<any>

/**
 * Creates and changes tables, like Laravel's `Schema`. A migration gets it as its argument:
 *
 * ```ts
 * export default migration({
 *   up: (schema) =>
 *     schema.create('posts', (table) => {
 *       table.id()
 *       table.string('title')
 *       table.timestamps()
 *     }),
 *   down: (schema) => schema.drop('posts'),
 * })
 * ```
 *
 * Each method returns a Promise. Changes run one after the other, in the order they were asked
 * for, and Marg waits for all of them before the migration counts as done, even ones that were
 * not awaited.
 */
export class Schema {
  private readonly family: SqlFamily
  private queue: Promise<unknown> = Promise.resolve()
  private readonly pending = new Set<Promise<unknown>>()

  /** @internal */
  constructor(
    private readonly db: AnyKysely,
    readonly driver: DatabaseDriver,
  ) {
    this.family = sqlFamily(driver)
  }

  /** Creates a table: `schema.create('posts', (table) => { table.id(); … })`. */
  create(table: string, define: (table: Blueprint) => void): Promise<void> {
    return this.run(() => this.createTable(table, define))
  }

  /** Changes a table: add, change, rename or drop columns, add or drop indexes and foreign keys. */
  table(table: string, define: (table: Blueprint) => void): Promise<void> {
    return this.run(() => this.alterTable(table, define))
  }

  /** Drops a table. It is an error if the table does not exist. */
  drop(table: string): Promise<void> {
    return this.run(() => this.db.schema.dropTable(table).execute())
  }

  /** Drops a table if it exists. */
  dropIfExists(table: string): Promise<void> {
    return this.run(() => this.db.schema.dropTable(table).ifExists().execute())
  }

  /** Renames a table. */
  rename(from: string, to: string): Promise<void> {
    return this.run(() => this.db.schema.alterTable(from).renameTo(to).execute())
  }

  /** True when the table exists. */
  hasTable(table: string): Promise<boolean> {
    return this.run(() => tableExists(this.db, this.family, table))
  }

  /** True when the table has the column. */
  hasColumn(table: string, column: string): Promise<boolean> {
    return this.run(async () => (await columnNames(this.db, this.family, table)).includes(column))
  }

  /**
   * @internal Waits for every change asked for, also the ones the migration did not await.
   * Throws the first error.
   */
  async settle() {
    while (this.pending.size > 0) {
      const results = await Promise.allSettled([...this.pending])
      const failed = results.find((result) => result.status === 'rejected')
      if (failed !== undefined) throw failed.reason
    }
  }

  /** Runs changes one after the other, and keeps track of them for `settle()`. */
  private run<Result>(change: () => Promise<Result>): Promise<Result> {
    const result = this.queue.then(change)
    this.queue = result.catch(() => {})
    this.pending.add(result)
    void result.then(
      () => this.pending.delete(result),
      () => {}, // kept in `pending`, so settle() reports it
    )
    return result
  }

  private async createTable(table: string, define: (table: Blueprint) => void) {
    const blueprint = new Blueprint(table)
    define(blueprint)
    const commands = blueprint.commands()
    const columns: ColumnState[] = []
    const indexes: Extract<TableCommand, { kind: 'addIndex' }>[] = []
    const foreignKeys: Extract<TableCommand, { kind: 'addForeign' }>[] = []
    for (const command of commands) {
      if (command.kind === 'addColumn') columns.push(command.column)
      else if (command.kind === 'addIndex') indexes.push(command)
      else if (command.kind === 'addForeign') foreignKeys.push(command)
      else {
        throw new MigrationError(
          `schema.create('${table}') can only add columns, indexes and foreign keys. ` +
            `Change an existing table with schema.table('${table}', (table) => { … }).`,
        )
      }
    }
    if (columns.length === 0) {
      throw new MigrationError(`schema.create('${table}') needs at least one column.`)
    }

    let builder: CreateTableBuilder<string, string> = this.db.schema.createTable(table)
    for (const column of columns) {
      builder = builder.addColumn(column.name, sql.raw(columnType(column, this.family)), (c) =>
        columnModifiers(c, column, this.family),
      )
    }
    for (const foreign of foreignKeys) {
      builder = builder.addForeignKeyConstraint(
        foreign.name,
        foreign.foreign.columns,
        foreign.table,
        foreign.foreign.references,
        (c) => foreignKeyActions(c, foreign.foreign),
      )
    }
    // PostgreSQL and MySQL keep unique constraints in the table; SQLite gets unique indexes, which
    // it can drop later without rebuilding the table.
    const separateIndexes = indexes.filter((index) => !index.unique || this.family === 'sqlite')
    for (const index of indexes) {
      if (!separateIndexes.includes(index)) {
        builder = builder.addUniqueConstraint(index.name, index.columns)
      }
    }
    await builder.execute()
    for (const index of separateIndexes) await this.createIndex(table, index)
  }

  private async alterTable(table: string, define: (table: Blueprint) => void) {
    const blueprint = new Blueprint(table)
    define(blueprint)
    const commands = blueprint.commands()
    for (const command of commands) {
      if (
        (command.kind === 'addColumn' || command.kind === 'changeColumn') &&
        command.column.primary === true
      ) {
        throw new MigrationError(
          `The column '${command.column.name}' can only be the primary key when the table is ` +
            `created: use .primary() in schema.create('${table}', …).`,
        )
      }
    }
    if (this.family === 'sqlite') {
      await alterSqliteTable(this.db, table, commands)
      return
    }
    for (const command of commands) await this.alter(table, command)
  }

  /** One change on PostgreSQL, MySQL or MariaDB. */
  private async alter(table: string, command: TableCommand) {
    const family = this.family
    const alter = () => this.db.schema.alterTable(table)
    switch (command.kind) {
      case 'addColumn': {
        const { column } = command
        await alter()
          .addColumn(column.name, sql.raw(columnType(column, family)), (c) =>
            columnModifiers(c, column, family),
          )
          .execute()
        return
      }
      case 'changeColumn': {
        const { column } = command
        const type = sql.raw(columnType(column, family))
        if (family === 'mysql') {
          await alter()
            .modifyColumn(column.name, type, (c) => columnModifiers(c, column, family))
            .execute()
          return
        }
        await alter()
          .alterColumn(column.name, (c) => c.setDataType(type))
          .alterColumn(column.name, (c) => (column.nullable ? c.dropNotNull() : c.setNotNull()))
          .alterColumn(column.name, (c) =>
            column.default === undefined
              ? c.dropDefault()
              : c.setDefault(defaultValue(column, family)),
          )
          .execute()
        return
      }
      case 'renameColumn':
        await alter().renameColumn(command.from, command.to).execute()
        return
      case 'dropColumn': {
        const [first, ...rest] = command.columns
        if (first === undefined) return
        let builder = alter().dropColumn(first)
        for (const column of rest) builder = builder.dropColumn(column)
        await builder.execute()
        return
      }
      case 'addIndex':
        if (command.unique && family === 'pgsql') {
          await alter().addUniqueConstraint(command.name, command.columns).execute()
        } else {
          await this.createIndex(table, command)
        }
        return
      case 'dropIndex':
        if (family === 'mysql') {
          await this.db.schema.dropIndex(command.name).on(table).execute()
        } else if (command.unique) {
          await alter().dropConstraint(command.name).execute()
        } else {
          await this.db.schema.dropIndex(command.name).execute()
        }
        return
      case 'addForeign':
        await alter()
          .addForeignKeyConstraint(
            command.name,
            command.foreign.columns,
            command.table,
            command.foreign.references,
            (c) => foreignKeyActions(c, command.foreign),
          )
          .execute()
        return
      case 'dropForeign':
        if (family === 'mysql') {
          await sql`alter table ${sql.table(table)} drop foreign key ${sql.id(command.name)}`.execute(
            this.db,
          )
        } else {
          await alter().dropConstraint(command.name).execute()
        }
        return
    }
  }

  private async createIndex(
    table: string,
    index: { name: string; unique: boolean; columns: string[] },
  ) {
    let builder = this.db.schema.createIndex(index.name).on(table).columns(index.columns)
    if (index.unique) builder = builder.unique()
    await builder.execute()
  }
}

/** True when the table exists (in the current schema on PostgreSQL). */
export async function tableExists(db: AnyKysely, family: SqlFamily, table: string) {
  const query =
    family === 'sqlite'
      ? sql<{
          found: number
        }>`select 1 as found from sqlite_master where type = 'table' and name = ${table}`
      : family === 'pgsql'
        ? sql<{
            found: number
          }>`select 1 as found from information_schema.tables where table_schema = current_schema() and table_name = ${table}`
        : sql<{
            found: number
          }>`select 1 as found from information_schema.tables where table_schema = database() and table_name = ${table}`
  return (await query.execute(db)).rows.length > 0
}

async function columnNames(db: AnyKysely, family: SqlFamily, table: string) {
  const query =
    family === 'sqlite'
      ? sql<{ name: string }>`select name from pragma_table_info(${table})`
      : family === 'pgsql'
        ? sql<{
            name: string
          }>`select column_name as name from information_schema.columns where table_schema = current_schema() and table_name = ${table}`
        : sql<{
            name: string
          }>`select column_name as name from information_schema.columns where table_schema = database() and table_name = ${table}`
  return (await query.execute(db)).rows.map((row) => row.name)
}
