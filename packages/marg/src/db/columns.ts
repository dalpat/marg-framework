import { sql } from 'kysely'
import type { ColumnKind } from './blueprint.js'
import { migrationsTable } from './migrator.js'
import type { AnyKysely } from './schema.js'
import type { DatabaseDriver, SqlFamily } from './settings.js'

/**
 * What a column's value turns into in a model (a "cast"). Marg knows it from the column type the
 * migration created, so models need no `casts` list:
 * - `boolean`: `true`/`false` (SQLite and MySQL store 1/0),
 * - `date` (a day) and `datetime` (a moment): a `Date` (SQLite stores text),
 * - `json`: the object, array or value (some drivers give text),
 * - `decimal`: exact text, like `'10.50'` (SQLite gives a number).
 */
export type ColumnCast = 'boolean' | 'date' | 'datetime' | 'json' | 'decimal'

/** The cast of a column type from a migration (`table.boolean('published')` → `boolean`). */
export function kindCast(kind: ColumnKind): ColumnCast | undefined {
  switch (kind) {
    case 'boolean':
      return 'boolean'
    case 'date':
      return 'date'
    case 'dateTime':
    case 'timestamp':
      return 'datetime'
    case 'json':
      return 'json'
    case 'decimal':
      return 'decimal'
    default:
      return undefined
  }
}

/** One column of a table, as the database describes it. @internal */
export interface ColumnInfo {
  /** The database name: `author_id`. */
  readonly name: string
  /** The type the database reports, lowercase: `tinyint(1)`, `varchar`, `timestamp`… */
  readonly type: string
  readonly cast: ColumnCast | undefined
  /** Digits after the point of a decimal, when the database says (SQLite: `numeric(8, 2)`). */
  readonly scale?: number | undefined
  /**
   * A JSON column the driver gives as text: MariaDB's `json` is `longtext` with a
   * `json_valid()` check (SQLite's JSON is text too; it is parsed by its family).
   */
  readonly jsonText?: boolean | undefined
}

/** Every table of the database and its columns, in order. The `migrations` table is left out. */
export type TableColumns = Map<string, ColumnInfo[]>

/**
 * Reads the columns of every table with one query (the current schema on PostgreSQL). Models use
 * it for their casts; `marg db:types --from-database` too. A column a migration made gets the
 * same cast here as `kindCast` gives it in `database/types.ts`, so types and values agree.
 * @internal
 */
export async function readColumns(
  db: AnyKysely,
  family: SqlFamily,
  driver?: DatabaseDriver,
): Promise<TableColumns> {
  const query =
    family === 'sqlite'
      ? sql<ColumnRow>`select m.name as table_name, p.name as column_name, p.type as data_type, p.type as column_type
          from sqlite_master m join pragma_table_info(m.name) p
          where m.type = 'table' and m.name not like 'sqlite_%' order by m.name, p.cid`
      : family === 'pgsql'
        ? sql<ColumnRow>`select table_name as table_name, column_name as column_name, udt_name as data_type, udt_name as column_type
            from information_schema.columns where table_schema = current_schema()
            order by table_name, ordinal_position`
        : sql<ColumnRow>`select table_name as table_name, column_name as column_name, data_type as data_type, column_type as column_type
            from information_schema.columns where table_schema = database()
            order by table_name, ordinal_position`
  const { rows } = await query.execute(db)
  const jsonColumns = driver === 'mariadb' ? await mariadbJsonColumns(db) : new Set<string>()
  const tables: TableColumns = new Map()
  for (const row of rows) {
    const field = fieldReader(row)
    const table = field('table_name')
    if (table === migrationsTable) continue
    const name = field('column_name')
    const dataType = field('data_type').toLowerCase()
    const columnType = field('column_type').toLowerCase()
    let columns = tables.get(table)
    if (columns === undefined) {
      columns = []
      tables.set(table, columns)
    }
    const jsonText = dataType === 'longtext' && jsonColumns.has(`${table}.${name}`)
    const cast = jsonText ? 'json' : columnCast(dataType, columnType, family)
    columns.push({
      name,
      type: columnType,
      cast,
      scale: cast === 'decimal' ? decimalScale(columnType) : undefined,
      ...(jsonText ? { jsonText } : {}),
    })
  }
  return tables
}

/** MySQL may name the fields in capitals, whatever the alias says. */
function fieldReader(row: unknown) {
  const record = row as Record<string, unknown>
  return (name: string) => String(record[name] ?? record[name.toUpperCase()] ?? '')
}

/**
 * MariaDB's JSON columns, as `table.column`: MariaDB makes `json` a `longtext` with the check
 * `json_valid(\`column\`)`, and reports the column as `longtext`.
 */
async function mariadbJsonColumns(db: AnyKysely): Promise<Set<string>> {
  const { rows } = await sql<{
    table_name: string
    check_clause: string
  }>`select table_name as table_name, check_clause as check_clause
      from information_schema.check_constraints where constraint_schema = database()`.execute(db)
  const columns = new Set<string>()
  for (const row of rows) {
    const field = fieldReader(row)
    const match = /^\s*json_valid\(\s*`?([^`()]+?)`?\s*\)\s*$/i.exec(field('check_clause'))
    if (match?.[1] !== undefined) columns.add(`${field('table_name')}.${match[1]}`)
  }
  return columns
}

interface ColumnRow {
  table_name: string
  column_name: string
  data_type: string
  column_type: string
}

/**
 * The cast of a column type. Booleans are `tinyint(1)` on SQLite and MySQL (what
 * `table.boolean()` creates); SQLite keeps the declared type, so dates and JSON are known too.
 */
export function columnCast(
  dataType: string,
  columnType: string,
  family: SqlFamily,
): ColumnCast | undefined {
  if (family === 'sqlite') {
    const type = columnType.replace(/\s+/g, '')
    if (type === 'tinyint(1)' || type === 'boolean' || type === 'bool') return 'boolean'
    if (type === 'date') return 'date'
    if (type === 'datetime' || type === 'timestamp') return 'datetime'
    if (type === 'json' || type === 'jsonb') return 'json'
    if (/^(numeric|decimal)(\(|$)/.test(type)) return 'decimal'
    return undefined
  }
  if (family === 'pgsql') {
    if (dataType === 'bool') return 'boolean'
    if (dataType === 'date') return 'date'
    if (dataType === 'timestamp' || dataType === 'timestamptz') return 'datetime'
    if (dataType === 'json' || dataType === 'jsonb') return 'json'
    if (dataType === 'numeric') return 'decimal'
    return undefined
  }
  if (columnType.replace(/\s+/g, '') === 'tinyint(1)') return 'boolean'
  if (dataType === 'date') return 'date'
  if (dataType === 'datetime' || dataType === 'timestamp') return 'datetime'
  if (dataType === 'json') return 'json'
  if (dataType === 'decimal') return 'decimal'
  return undefined
}

/** `numeric(8, 2)` → 2. PostgreSQL and MySQL give decimals as text already, with their digits. */
function decimalScale(columnType: string): number | undefined {
  const match = /\(\s*\d+\s*,\s*(\d+)\s*\)/.exec(columnType)
  return match?.[1] === undefined ? undefined : Number(match[1])
}
