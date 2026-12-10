/**
 * Replays the migrations in memory, with no database, to know the tables they make. `marg
 * db:types` writes `database/types.ts` from the result, so the migrations are the one source of
 * the types (like Laravel Rust and Go, which keep the types in code and never need a database).
 */
import {
  type CompiledQuery,
  type DatabaseConnection,
  DummyDriver,
  Kysely,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
} from 'kysely'
import { type FacadeRoot, startFacadeRoot, stopFacadeRoot } from '../core/facade.js'
import { Blueprint, type ColumnKind, type ColumnState } from './blueprint.js'
import { type ColumnCast, kindCast, type TableColumns } from './columns.js'
import { MigrationError } from './errors.js'
import { DatabaseManager } from './manager.js'
import { loadMigration, type MigrationFile } from './migrator.js'
import { type AnyKysely, Schema } from './schema.js'

/** A column, as the migrations leave it. */
export interface ReplayedColumn {
  /** The database name: `author_id`. */
  readonly name: string
  /** The column type the migration asked for: `string`, `boolean`, `decimal`… */
  readonly kind: ColumnKind
  readonly nullable: boolean
  /** The database fills it when a new row leaves it out: an auto-increment id, or a default. */
  readonly generated: boolean
  /** Digits after the point, for `decimal`. */
  readonly scale?: number | undefined
}

/** The tables the migrations make, by name, each with its columns in order. */
export type ReplayedTables = ReadonlyMap<string, readonly ReplayedColumn[]>

export interface ReplayResult {
  readonly tables: ReplayedTables
  /** Things the replay could not see (raw SQL, a data step that failed). Each is one message. */
  readonly warnings: readonly string[]
}

export interface ReplayOptions {
  /** Binds more values (the config, the app code) for models used inside migrations. */
  readonly bind?: (root: FacadeRoot) => void
}

/**
 * Runs the `up` of every migration file, in order, against a schema that only records what it is
 * asked for. Data steps (models and `DB` inside a migration) run against a database that is not
 * there: they read no rows and write nothing, so they are skipped without a word. SQL that the
 * recorder can't read (`sql\`…\``, `DB.kysely().schema`) gives a warning.
 */
export async function replayMigrations(
  files: readonly MigrationFile[],
  options: ReplayOptions = {},
): Promise<ReplayResult> {
  // Load every file first, so a broken file stops the replay before anything runs.
  const migrations = await Promise.all(
    files.map(async (file) => ({ file, migration: await loadMigration(file) })),
  )
  const state = new ReplayState()
  const warnings: string[] = []
  let current = ''
  let rawSql = false
  const db = replayKysely((query) => {
    if (dataQueries.has(query.query.kind)) return
    if (query.query.kind === 'RawNode' && transactionControl.test(query.sql)) return
    rawSql = true
    state.rawSqlSeen = true
  })

  const root = startFacadeRoot()
  options.bind?.(root)
  root.bind(
    DatabaseManager,
    DatabaseManager.replaying(db, () => state.tableColumns()),
  )
  try {
    for (const { file, migration } of migrations) {
      current = file.name
      rawSql = false
      const schema = new RecordingSchema(db, state, file.name)
      try {
        await migration.up(schema)
        await schema.settle()
      } catch (error) {
        if (schema.failed(error)) throw error
        warnings.push(
          `The migration ${current} stopped during the replay: ${(error as Error).message ?? String(error)}. ` +
            'Its data steps run without a database here, so the schema changes after that point ' +
            "can't be read; types may be incomplete. Use `marg db:types --from-database`.",
        )
        continue
      }
      if (rawSql) {
        warnings.push(
          `The migration ${current} runs raw SQL, so its schema changes can't be read; types may ` +
            'be incomplete. Use `marg db:types --from-database`.',
        )
      }
    }
  } finally {
    stopFacadeRoot(root)
  }
  return { tables: state.snapshot(), warnings }
}

/** What models and `DB.kysely()` send that only reads or writes rows: skipped in a replay. */
const dataQueries = new Set([
  'SelectQueryNode',
  'InsertQueryNode',
  'UpdateQueryNode',
  'DeleteQueryNode',
  'MergeQueryNode',
])

/** `DB.transaction()` inside a migration sends these itself; they change no table. */
const transactionControl = /^\s*(savepoint|release|rollback|begin|commit|start transaction)\b/i

/** Kysely on a database that is not there: every query gives no rows. */
function replayKysely(seen: (query: CompiledQuery) => void): AnyKysely {
  class ReplayDriver extends DummyDriver {
    override async acquireConnection(): Promise<DatabaseConnection> {
      return {
        async executeQuery<Row>(query: CompiledQuery) {
          seen(query)
          return { rows: [] as Row[] }
        },
        async *streamQuery() {},
      }
    }
  }
  return new Kysely<object>({
    dialect: {
      createAdapter: () => new SqliteAdapter(),
      createDriver: () => new ReplayDriver(),
      createIntrospector: (kysely) => new SqliteIntrospector(kysely),
      createQueryCompiler: () => new SqliteQueryCompiler(),
    },
  }) as AnyKysely
}

/** The tables so far. */
class ReplayState {
  readonly tables = new Map<string, ColumnState[]>()
  /** A migration ran raw SQL: tables may exist that the replay does not know. */
  rawSqlSeen = false

  /** The tables, as models see them while a migration's data steps run. */
  tableColumns(): TableColumns {
    return new Map(
      [...this.tables].map(([table, columns]) => [
        table,
        columns.map((column) => ({
          name: column.name,
          type: column.kind,
          cast: kindCast(column.kind) as ColumnCast | undefined,
          scale: column.kind === 'decimal' ? column.scale : undefined,
        })),
      ]),
    )
  }

  snapshot(): ReplayedTables {
    return new Map(
      [...this.tables].map(([table, columns]) => [
        table,
        columns.map((column) => ({
          name: column.name,
          kind: column.kind,
          nullable: column.nullable,
          generated: column.kind === 'bigIncrements' || column.default !== undefined,
          ...(column.kind === 'decimal' ? { scale: column.scale ?? 2 } : {}),
        })),
      ]),
    )
  }
}

/**
 * The `schema` a migration gets during a replay: it keeps the tables in memory and changes no
 * database. It refuses what the database would refuse (a table that already exists, a column
 * that is not there), so the replay fails where `marg migrate` would.
 */
class RecordingSchema extends Schema {
  private readonly errors: unknown[] = []

  constructor(
    db: AnyKysely,
    private readonly state: ReplayState,
    private readonly migrationName: string,
  ) {
    super(db, 'sqlite')
  }

  override create(table: string, define: (table: Blueprint) => void): Promise<void> {
    return this.record(() => {
      if (this.state.tables.has(table)) this.fail(`the table '${table}' already exists`)
      const blueprint = new Blueprint(table)
      define(blueprint)
      const columns: ColumnState[] = []
      for (const command of blueprint.commands()) {
        if (command.kind === 'addColumn') this.addColumn(table, columns, command.column)
        else if (command.kind !== 'addIndex' && command.kind !== 'addForeign') {
          throw new MigrationError(
            `schema.create('${table}') can only add columns, indexes and foreign keys. ` +
              `Change an existing table with schema.table('${table}', (table) => { … }).`,
          )
        }
      }
      if (columns.length === 0) {
        throw new MigrationError(`schema.create('${table}') needs at least one column.`)
      }
      this.state.tables.set(table, columns)
    })
  }

  override table(table: string, define: (table: Blueprint) => void): Promise<void> {
    return this.record(() => {
      const blueprint = new Blueprint(table)
      define(blueprint)
      const columns = this.state.tables.get(table)
      if (columns === undefined) {
        // Raw SQL may have made it: the warning for that is already there.
        if (this.state.rawSqlSeen) return
        this.fail(`it changes the table '${table}', which does not exist`)
      }
      for (const command of blueprint.commands()) {
        switch (command.kind) {
          case 'addColumn':
            this.addColumn(table, columns, command.column)
            break
          case 'changeColumn': {
            const index = this.columnIndex(table, columns, command.column.name)
            columns[index] = { ...command.column, change: false }
            break
          }
          case 'renameColumn': {
            const index = this.columnIndex(table, columns, command.from)
            if (columns.some((column) => column.name === command.to)) {
              this.fail(`the table '${table}' already has a column '${command.to}'`)
            }
            columns[index] = { ...(columns[index] as ColumnState), name: command.to }
            break
          }
          case 'dropColumn':
            for (const name of command.columns) {
              columns.splice(this.columnIndex(table, columns, name), 1)
            }
            break
          default:
            // Indexes and foreign keys do not change the types.
            break
        }
      }
    })
  }

  override drop(table: string): Promise<void> {
    return this.record(() => {
      if (!this.state.tables.delete(table) && !this.state.rawSqlSeen) {
        this.fail(`it drops the table '${table}', which does not exist`)
      }
    })
  }

  override dropIfExists(table: string): Promise<void> {
    return this.record(() => {
      this.state.tables.delete(table)
    })
  }

  override rename(from: string, to: string): Promise<void> {
    return this.record(() => {
      const columns = this.state.tables.get(from)
      if (columns === undefined) {
        if (this.state.rawSqlSeen) return
        this.fail(`it renames the table '${from}', which does not exist`)
      }
      if (this.state.tables.has(to)) this.fail(`the table '${to}' already exists`)
      this.state.tables.delete(from)
      this.state.tables.set(to, columns)
    })
  }

  override hasTable(table: string): Promise<boolean> {
    return Promise.resolve(this.state.tables.has(table))
  }

  override hasColumn(table: string, column: string): Promise<boolean> {
    return Promise.resolve(
      this.state.tables.get(table)?.some((candidate) => candidate.name === column) ?? false,
    )
  }

  override async settle() {
    if (this.errors.length > 0) throw this.errors[0]
  }

  /** The error came from the recorder (the migration itself is wrong), not from a data step. */
  failed(error: unknown) {
    return this.errors.includes(error)
  }

  /** Runs a change now. A failure is kept for `settle()`, also when the migration did not await. */
  private record(change: () => void): Promise<void> {
    try {
      change()
      return Promise.resolve()
    } catch (error) {
      this.errors.push(error)
      const failed = Promise.reject(error)
      failed.catch(() => {})
      return failed
    }
  }

  private addColumn(table: string, columns: ColumnState[], column: ColumnState) {
    if (columns.some((existing) => existing.name === column.name)) {
      this.fail(`the table '${table}' already has a column '${column.name}'`)
    }
    columns.push({ ...column })
  }

  private columnIndex(table: string, columns: readonly ColumnState[], name: string) {
    const index = columns.findIndex((column) => column.name === name)
    if (index === -1) this.fail(`the table '${table}' has no column '${name}'`)
    return index
  }

  private fail(problem: string): never {
    throw new MigrationError(
      `The migration ${this.migrationName} can't run: ${problem}. \`marg migrate\` would fail ` +
        'the same way. Fix the migration.',
    )
  }
}
