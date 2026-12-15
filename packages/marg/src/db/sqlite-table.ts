/**
 * Table changes on SQLite. SQLite's `ALTER TABLE` can only add, rename and drop columns, so Marg
 * fixes the rest for you (DESIGN section 9), the same way Laravel does:
 *
 * - drop an indexed column: drop its indexes first, then the column;
 * - add a UNIQUE column: add the column, then a unique index;
 * - change a column, add or drop a foreign key, drop a unique constraint: rebuild the table
 *   (create a new table, copy the rows, drop the old table, rename the new one);
 * - add a NOT NULL column without a default: a clear error.
 *
 * A rebuild needs foreign keys switched off, which SQLite only allows outside a transaction. The
 * migrator does that for the whole run and checks every foreign key at the end of each migration
 * (`PRAGMA foreign_key_check`), so a rebuild never deletes or loses rows.
 */
import { type CreateTableBuilder, sql } from 'kysely'
import { type ColumnState, indexName, type TableCommand } from './blueprint.js'
import { MigrationError } from './errors.js'
import { columnType, defaultValue, notNullWithoutDefault } from './grammar.js'
import type { AnyKysely } from './schema.js'

interface SqliteColumn {
  name: string
  /** The column's name in the old table; `undefined` for a new column (no data to copy). */
  from: string | undefined
  type: string
  notNull: boolean
  default: { sql: string } | { value: unknown } | undefined
}

interface SqliteIndex {
  name: string
  unique: boolean
  columns: string[]
  /** `c`: CREATE INDEX; `u`: a UNIQUE constraint in the table; `pk`: the primary key. */
  origin: string
  /** The original SQL of a partial or expression index, kept as it is. */
  verbatimSql: string | undefined
}

interface SqliteForeignKey {
  name: string
  columns: string[]
  table: string
  references: string[]
  onDelete: string
  onUpdate: string
}

/** @internal A table as SQLite describes it. */
export interface SqliteTable {
  name: string
  columns: SqliteColumn[]
  primaryKey: string[]
  autoIncrement: boolean
  indexes: SqliteIndex[]
  foreignKeys: SqliteForeignKey[]
  hasGeneratedColumns: boolean
  /** What a rebuild can't carry over (CHECK, COLLATE, …), for the error. */
  unkept: string[]
  /** The table's triggers (`create trigger …`), made again after a rebuild. */
  triggers: { name: string; sql: string }[]
}

/** @internal Applies the commands of one `schema.table(…)` on SQLite. */
export async function alterSqliteTable(db: AnyKysely, table: string, commands: TableCommand[]) {
  const current = await readSqliteTable(db, table)
  if (needsRebuild(current, commands)) {
    for (const command of commands) applyToModel(current, command)
    await rebuildTable(db, current)
    return
  }

  // Foreign keys of columns added here can go in the column itself, so no rebuild is needed.
  const inlineForeign = new Map<string, Extract<TableCommand, { kind: 'addForeign' }>>()
  for (const command of commands) {
    if (command.kind === 'addForeign' && command.foreign.columns.length === 1) {
      inlineForeign.set(command.foreign.columns[0] as string, command)
    }
  }

  for (const command of commands) {
    switch (command.kind) {
      case 'addColumn': {
        const { column } = command
        if (!column.nullable && column.default === undefined) {
          throw notNullWithoutDefault(table, column.name)
        }
        const foreign = inlineForeign.get(column.name)
        await db.schema
          .alterTable(table)
          .addColumn(column.name, sql.raw(columnType(column, 'sqlite')), (c) => {
            let result = c
            if (!column.nullable) result = result.notNull()
            if (column.default !== undefined) {
              result = result.defaultTo(defaultValue(column, 'sqlite'))
            }
            if (foreign !== undefined) {
              result = result.references(`${foreign.table}.${foreign.foreign.references[0]}`)
              if (foreign.foreign.onDelete) result = result.onDelete(foreign.foreign.onDelete)
              if (foreign.foreign.onUpdate) result = result.onUpdate(foreign.foreign.onUpdate)
            }
            return result
          })
          .execute()
        break
      }
      case 'addForeign':
        // Added with its column above (needsRebuild() sent every other foreign key to a rebuild).
        break
      case 'renameColumn':
        await db.schema.alterTable(table).renameColumn(command.from, command.to).execute()
        break
      case 'dropColumn':
        for (const column of command.columns) {
          // SQLite refuses to drop a column an index still points to: drop those indexes first.
          const live = await readSqliteTable(db, table)
          for (const index of live.indexes) {
            if (index.origin === 'c' && index.columns.includes(column)) {
              await db.schema.dropIndex(index.name).execute()
            }
          }
          await db.schema.alterTable(table).dropColumn(column).execute()
        }
        break
      case 'addIndex': {
        let builder = db.schema.createIndex(command.name).on(table).columns(command.columns)
        if (command.unique) builder = builder.unique()
        await builder.execute()
        break
      }
      case 'dropIndex': {
        const live = await readSqliteTable(db, table)
        const index = findIndex(live, command)
        if (index === undefined) throw noSuchIndex(table, command.name)
        await db.schema.dropIndex(index.name).execute()
        break
      }
      case 'changeColumn':
      case 'dropForeign':
        // Always a rebuild: needsRebuild() returned true for these.
        break
    }
  }
}

/** True when SQLite's ALTER TABLE can't do one of the commands, so the table is rebuilt. */
function needsRebuild(table: SqliteTable, commands: readonly TableCommand[]) {
  const addedHere = new Set(
    commands.flatMap((command) => (command.kind === 'addColumn' ? [command.column.name] : [])),
  )
  return commands.some((command) => {
    switch (command.kind) {
      case 'changeColumn':
      case 'dropForeign':
        return true
      case 'addColumn':
        return command.column.kind === 'bigIncrements'
      case 'addForeign':
        return (
          command.foreign.columns.length !== 1 ||
          !addedHere.has(command.foreign.columns[0] as string)
        )
      case 'dropColumn':
        return command.columns.some(
          (column) =>
            table.primaryKey.includes(column) ||
            table.foreignKeys.some((foreign) => foreign.columns.includes(column)) ||
            table.indexes.some(
              (index) =>
                index.columns.includes(column) &&
                (index.origin !== 'c' || index.verbatimSql !== undefined),
            ),
        )
      case 'dropIndex': {
        const index = findIndex(table, command)
        return index !== undefined && index.origin !== 'c'
      }
      default:
        return false
    }
  })
}

/** The index a `dropIndex` / `dropUnique` means: by name, else (for a constraint) by its columns. */
function findIndex(
  table: SqliteTable,
  command: Extract<TableCommand, { kind: 'dropIndex' }>,
): SqliteIndex | undefined {
  const byName = table.indexes.find((index) => index.name === command.name)
  if (byName !== undefined) return byName
  // A UNIQUE constraint has no name of its own (`sqlite_autoindex_…`): match its columns.
  return table.indexes.find(
    (index) =>
      index.origin === 'u' &&
      indexName(table.name, index.columns, 'unique') ===
        (command.columns === undefined
          ? command.name
          : indexName(table.name, command.columns, 'unique')),
  )
}

function noSuchIndex(table: string, name: string) {
  return new MigrationError(`The table '${table}' has no index named '${name}'.`)
}

/** Changes the description of the table; `rebuildTable` then makes the real table match it. */
function applyToModel(table: SqliteTable, command: TableCommand) {
  const column = (name: string) => {
    const found = table.columns.find((candidate) => candidate.name === name)
    if (found === undefined) {
      throw new MigrationError(`The table '${table.name}' has no column named '${name}'.`)
    }
    return found
  }
  switch (command.kind) {
    case 'addColumn': {
      const { column: added } = command
      if (added.kind === 'bigIncrements') {
        throw new MigrationError(
          `Cannot add the primary key '${added.name}' to the existing table '${table.name}' on SQLite.`,
        )
      }
      if (!added.nullable && added.default === undefined) {
        throw notNullWithoutDefault(table.name, added.name)
      }
      table.columns.push({ ...newColumn(added), from: undefined })
      return
    }
    case 'changeColumn': {
      const existing = column(command.column.name)
      Object.assign(existing, newColumn(command.column))
      return
    }
    case 'renameColumn': {
      const existing = column(command.from)
      existing.name = command.to
      const rename = (name: string) => (name === command.from ? command.to : name)
      table.primaryKey = table.primaryKey.map(rename)
      for (const index of table.indexes) {
        if (index.verbatimSql !== undefined && index.columns.includes(command.from)) {
          throw new MigrationError(
            `Cannot rename '${command.from}' on SQLite: the partial or expression index ` +
              `'${index.name}' uses it. Drop the index first, then add it again after the rename.`,
          )
        }
        index.columns = index.columns.map(rename)
      }
      for (const foreign of table.foreignKeys) foreign.columns = foreign.columns.map(rename)
      return
    }
    case 'dropColumn':
      for (const name of command.columns) {
        column(name)
        table.columns = table.columns.filter((candidate) => candidate.name !== name)
        table.primaryKey = table.primaryKey.filter((candidate) => candidate !== name)
        table.indexes = table.indexes.filter((index) => !index.columns.includes(name))
        table.foreignKeys = table.foreignKeys.filter((foreign) => !foreign.columns.includes(name))
      }
      return
    case 'addIndex':
      if (table.indexes.some((index) => index.name === command.name)) {
        throw new MigrationError(
          `The table '${table.name}' already has an index named '${command.name}'.`,
        )
      }
      table.indexes.push({
        name: command.name,
        unique: command.unique,
        columns: command.columns,
        origin: 'c',
        verbatimSql: undefined,
      })
      return
    case 'dropIndex': {
      const index = findIndex(table, command)
      if (index === undefined) throw noSuchIndex(table.name, command.name)
      table.indexes = table.indexes.filter((candidate) => candidate !== index)
      return
    }
    case 'addForeign':
      table.foreignKeys.push({
        name: command.name,
        columns: command.foreign.columns,
        table: command.table,
        references: command.foreign.references,
        onDelete: command.foreign.onDelete ?? 'no action',
        onUpdate: command.foreign.onUpdate ?? 'no action',
      })
      return
    case 'dropForeign': {
      const before = table.foreignKeys.length
      table.foreignKeys = table.foreignKeys.filter(
        (foreign) =>
          foreign.name !== command.name &&
          !(command.columns !== undefined && sameItems(foreign.columns, command.columns)),
      )
      if (table.foreignKeys.length === before) {
        throw new MigrationError(
          `The table '${table.name}' has no foreign key named '${command.name}'.`,
        )
      }
      return
    }
  }
}

function newColumn(column: ColumnState): Omit<SqliteColumn, 'from' | 'name'> & { name: string } {
  return {
    name: column.name,
    type: columnType(column, 'sqlite'),
    notNull: !column.nullable,
    default: column.default === undefined ? undefined : { value: defaultValue(column, 'sqlite') },
  }
}

/** Rebuilds the table from its description: new table, copy the rows, drop the old, rename. */
async function rebuildTable(db: AnyKysely, table: SqliteTable) {
  const { rows } = await sql<{ foreign_keys: number }>`pragma foreign_keys`.execute(db)
  if (rows[0]?.foreign_keys !== 0) {
    throw new MigrationError(
      `Rebuilding the SQLite table '${table.name}' needs foreign keys switched off. ` +
        'Run table changes in a migration (`marg migrate`).',
    )
  }
  if (table.hasGeneratedColumns) {
    throw new MigrationError(
      `Marg can't rebuild the SQLite table '${table.name}': it has generated columns.`,
    )
  }
  // Nothing may be lost silently (DESIGN section 9): refuse what the new table can't keep.
  if (table.unkept.length > 0) {
    throw new MigrationError(
      `Marg can't rebuild the SQLite table '${table.name}': it has ${table.unkept.join(', ')}, ` +
        'which a rebuild would lose. Change this table with raw SQL in the migration ' +
        '(sql`…`.execute(DB.kysely())): make the new table, copy the rows, drop the old one, ' +
        'rename the new one.',
    )
  }

  const temporary = `__temp__${table.name}`
  let builder: CreateTableBuilder<string, string> = db.schema.createTable(temporary)
  const singlePrimaryKey = table.primaryKey.length === 1 ? table.primaryKey[0] : undefined
  for (const column of table.columns) {
    builder = builder.addColumn(column.name, sql.raw(column.type), (c) => {
      let result = c
      if (column.notNull) result = result.notNull()
      if (column.default !== undefined) {
        result = result.defaultTo(
          'sql' in column.default ? sql.raw(column.default.sql) : column.default.value,
        )
      }
      if (column.name === singlePrimaryKey) {
        result = result.primaryKey()
        if (table.autoIncrement) result = result.autoIncrement()
      }
      return result
    })
  }
  if (table.primaryKey.length > 1) {
    builder = builder.addPrimaryKeyConstraint(`${table.name}_primary`, table.primaryKey)
  }
  for (const foreign of table.foreignKeys) {
    builder = builder.addForeignKeyConstraint(
      foreign.name,
      foreign.columns,
      foreign.table,
      foreign.references,
      (c) => {
        let result = c
        if (foreign.onDelete !== 'no action') result = result.onDelete(foreign.onDelete as never)
        if (foreign.onUpdate !== 'no action') result = result.onUpdate(foreign.onUpdate as never)
        return result
      },
    )
  }
  await builder.execute()

  const copied = table.columns.filter((column) => column.from !== undefined)
  if (copied.length > 0) {
    await sql`insert into ${sql.table(temporary)} (${sql.join(copied.map((c) => sql.id(c.name)))}) select ${sql.join(
      copied.map((c) => sql.id(c.from as string)),
    )} from ${sql.table(table.name)}`.execute(db)
  }
  await db.schema.dropTable(table.name).execute()
  await db.schema.alterTable(temporary).renameTo(table.name).execute()

  for (const index of table.indexes) {
    if (index.origin === 'pk') continue
    if (index.verbatimSql !== undefined) {
      await sql.raw(index.verbatimSql).execute(db)
      continue
    }
    let indexBuilder = db.schema.createIndex(index.name).on(table.name).columns(index.columns)
    if (index.unique) indexBuilder = indexBuilder.unique()
    await indexBuilder.execute()
  }

  // Dropping the old table dropped its triggers: make them again, as they were.
  for (const trigger of table.triggers) {
    try {
      await sql.raw(trigger.sql).execute(db)
    } catch (error) {
      throw new MigrationError(
        `Marg rebuilt the SQLite table '${table.name}', but could not make its trigger ` +
          `'${trigger.name}' again: ${(error as Error).message}. Drop the trigger before this ` +
          'change, and create it again after it.',
      )
    }
  }
}

/** @internal Reads a table's columns, primary key, indexes and foreign keys from SQLite. */
export async function readSqliteTable(db: AnyKysely, name: string): Promise<SqliteTable> {
  const master = await sql<{
    sql: string
  }>`select sql from sqlite_master where type = 'table' and name = ${name}`.execute(db)
  const tableSql = master.rows[0]?.sql
  if (tableSql === undefined) {
    throw new MigrationError(`The table '${name}' does not exist.`)
  }

  const columnRows = await sql<{
    name: string
    type: string
    not_null: number
    dflt_value: string | null
    pk: number
    hidden: number
  }>`select name, type, "notnull" as not_null, dflt_value, pk, hidden from pragma_table_xinfo(${name}) order by cid`.execute(
    db,
  )
  const columns: SqliteColumn[] = columnRows.rows
    .filter((row) => row.hidden === 0)
    .map((row) => ({
      name: row.name,
      from: row.name,
      type: row.type,
      notNull: row.not_null === 1,
      default: row.dflt_value === null ? undefined : { sql: row.dflt_value },
    }))
  const primaryKey = columnRows.rows
    .filter((row) => row.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((row) => row.name)

  const indexRows = await sql<{
    name: string
    is_unique: number
    origin: string
    partial: number
  }>`select name, "unique" as is_unique, origin, partial from pragma_index_list(${name})`.execute(
    db,
  )
  const indexes: SqliteIndex[] = []
  for (const row of indexRows.rows) {
    const parts = await sql<{
      name: string | null
    }>`select name from pragma_index_info(${row.name}) order by seqno`.execute(db)
    const columnsOfIndex = parts.rows.map((part) => part.name)
    const isExpression = columnsOfIndex.some((column) => column === null)
    let verbatimSql: string | undefined
    if (row.partial === 1 || isExpression) {
      const indexSql = await sql<{
        sql: string | null
      }>`select sql from sqlite_master where type = 'index' and name = ${row.name}`.execute(db)
      verbatimSql = indexSql.rows[0]?.sql ?? undefined
    }
    const names = columnsOfIndex.filter((column): column is string => column !== null)
    indexes.push({
      name: row.origin === 'u' ? indexName(name, names, 'unique') : row.name,
      unique: row.is_unique === 1,
      columns: names,
      origin: row.origin,
      verbatimSql,
    })
  }

  const foreignRows = await sql<{
    id: number
    target: string
    source: string
    target_column: string | null
    on_update: string
    on_delete: string
  }>`select id, "table" as target, "from" as source, "to" as target_column, on_update, on_delete from pragma_foreign_key_list(${name}) order by id, seq`.execute(
    db,
  )
  const namesBySql = foreignKeyNames(tableSql)
  const byId = new Map<number, SqliteForeignKey>()
  for (const row of foreignRows.rows) {
    let foreign = byId.get(row.id)
    if (foreign === undefined) {
      foreign = {
        name: '',
        columns: [],
        table: row.target,
        references: [],
        onDelete: row.on_delete.toLowerCase(),
        onUpdate: row.on_update.toLowerCase(),
      }
      byId.set(row.id, foreign)
    }
    foreign.columns.push(row.source)
    foreign.references.push(row.target_column ?? (await primaryKeyOf(db, row.target)))
  }
  const foreignKeys = [...byId.values()]
  for (const foreign of foreignKeys) {
    foreign.name =
      namesBySql.get(foreign.columns.join(',')) ?? indexName(name, foreign.columns, 'foreign')
  }

  const triggers = await sql<{
    name: string
    sql: string | null
  }>`select name, sql from sqlite_master where type = 'trigger' and tbl_name = ${name} order by name`.execute(
    db,
  )

  return {
    name,
    columns,
    primaryKey,
    autoIncrement: /\bautoincrement\b/i.test(tableSql),
    indexes,
    foreignKeys,
    hasGeneratedColumns: columnRows.rows.some((row) => row.hidden !== 0),
    unkept: unkeptParts(tableSql),
    triggers: triggers.rows.flatMap((row) =>
      row.sql === null ? [] : [{ name: row.name, sql: row.sql }],
    ),
  }
}

/**
 * The parts of a CREATE TABLE that Marg's rebuild does not read, so it would lose them: CHECK
 * constraints, COLLATE, ON CONFLICT clauses, and the STRICT / WITHOUT ROWID table options.
 * Quoted text and names are left out first, so a default like 'check' is not one.
 */
function unkeptParts(tableSql: string): string[] {
  const code = tableSql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/g, ' ')
  const parts: string[] = []
  if (/\bcheck\s*\(/i.test(code)) parts.push('a CHECK constraint')
  if (/\bcollate\b/i.test(code)) parts.push('COLLATE')
  if (/\bon\s+conflict\b/i.test(code)) parts.push('ON CONFLICT')
  const options = code.slice(code.lastIndexOf(')') + 1)
  if (/\bstrict\b/i.test(options)) parts.push('STRICT')
  if (/\bwithout\s+rowid\b/i.test(options)) parts.push('WITHOUT ROWID')
  return parts
}

/** The names in `constraint "name" foreign key (…)` of a CREATE TABLE, by their columns. */
function foreignKeyNames(tableSql: string) {
  const names = new Map<string, string>()
  const pattern =
    /constraint\s+(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|(\w+))\s+foreign\s+key\s*\(([^)]*)\)/gi
  for (const match of tableSql.matchAll(pattern)) {
    const name = match[1] ?? match[2] ?? match[3] ?? match[4] ?? ''
    const columns = (match[5] ?? '')
      .split(',')
      .map((column) => column.trim().replace(/^["`[]|["`\]]$/g, ''))
    names.set(columns.join(','), name)
  }
  return names
}

async function primaryKeyOf(db: AnyKysely, table: string) {
  const { rows } = await sql<{
    name: string
  }>`select name from pragma_table_info(${table}) where pk > 0 order by pk`.execute(db)
  return rows[0]?.name ?? 'id'
}

function sameItems(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((item, index) => item === b[index])
}
