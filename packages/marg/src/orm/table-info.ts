import { currentTime } from '../core/clock.js'
import type { ColumnCast } from '../db/columns.js'
import { DB } from '../db/manager.js'
import type { AnyKysely } from '../db/schema.js'
import type { SqlFamily } from '../db/settings.js'
import { parseWallTime, wallDate, wallTime } from '../db/time-zone.js'
import { ModelError } from './errors.js'
import { camelCase, tableForClass } from './naming.js'

/** What the run-time code needs from a model class. @internal */
export interface ModelClassLike {
  new (attributes?: never): object
  readonly name: string
  readonly table?: string | undefined
  readonly timestamps?: boolean
  readonly hidden?: readonly string[]
}

/** A column of a model's table. @internal */
export interface Column {
  /** The database name: `author_id`. */
  readonly name: string
  /** The name in TypeScript: `authorId`. */
  readonly property: string
  /** The type the database reports, lowercase: `int8`, `varchar(255)`, `integer`… */
  readonly type?: string
  readonly cast: ColumnCast | undefined
  /** Digits after the point of a decimal, when known. */
  readonly scale?: number | undefined
  /** A JSON column the driver gives as text (SQLite; MariaDB's `longtext` JSON). */
  readonly jsonText?: boolean | undefined
}

/** A model's table, as the database has it. @internal */
export interface TableInfo {
  readonly table: string
  readonly family: SqlFamily
  /** The app's time zone (`APP_TIMEZONE`): dates are stored as its wall time. */
  readonly timezone: string
  /** By TypeScript name (camelCase). */
  readonly columns: ReadonlyMap<string, Column>
  /** By database name (snake_case). */
  readonly byName: ReadonlyMap<string, Column>
}

/** The table name of a model class: `static table`, else guessed from the class name. @internal */
export function tableName(model: ModelClassLike): string {
  return model.table ?? tableForClass(model.name)
}

/** Where queries go now: the current transaction (or migration connection), else the app's pool. @internal */
export function executor(): AnyKysely {
  return DB.kysely() as AnyKysely
}

/** The table and columns of a model. Marg reads the columns once (one query) and keeps them. @internal */
export async function tableInfo(model: ModelClassLike): Promise<TableInfo> {
  return tableInfoByName(tableName(model), model.name)
}

/** The table and columns of a table, by name. @internal */
export async function tableInfoByName(table: string, modelName?: string): Promise<TableInfo> {
  let columns = (await DB.tableColumns()).get(table)
  // A migration may have created the table after Marg read the columns: read them again once.
  if (columns === undefined) columns = (await DB.tableColumns({ reload: true })).get(table)
  if (columns === undefined) {
    throw new ModelError(
      modelName === undefined
        ? `The table '${table}' does not exist. Did you run \`marg migrate\`?`
        : `The table '${table}' of the model ${modelName} does not exist. Did you run ` +
            `\`marg migrate\`? If the table has another name, set it on the model: ` +
            `static override table = 'the_table_name'`,
    )
  }
  const family = DB.family()
  const list = columns.map((column) => ({
    name: column.name,
    property: camelCase(column.name),
    type: column.type,
    cast: column.cast,
    scale: column.scale,
    jsonText: column.jsonText,
  }))
  return {
    table,
    family,
    timezone: DB.settings?.timezone ?? 'UTC',
    columns: new Map(list.map((column) => [column.property, column])),
    byName: new Map(list.map((column) => [column.name, column])),
  }
}

/** The column of a TypeScript name; a clear error when the table has no such column. @internal */
export function columnOf(info: TableInfo, property: string, modelName: string): Column {
  const column = info.columns.get(property)
  if (column === undefined) {
    const known = [...info.columns.keys()].join(', ')
    throw new ModelError(
      `${modelName} has no column '${property}' (table '${info.table}'). Its columns are: ${known}.`,
    )
  }
  return column
}

/** A value as the model gives it: booleans, dates and JSON turned into JavaScript values. @internal */
export function readValue(
  column: Column | undefined,
  value: unknown,
  family: SqlFamily,
  timezone = 'UTC',
): unknown {
  if (value === null || value === undefined) return null
  switch (column?.cast) {
    case 'boolean':
      return typeof value === 'boolean' ? value : Boolean(Number(value))
    case 'json':
      // PostgreSQL and MySQL give the parsed value; SQLite and MariaDB (longtext) give text.
      if ((family === 'sqlite' || column.jsonText === true) && typeof value === 'string') {
        return JSON.parse(value)
      }
      return value
    case 'date':
    case 'datetime':
      return readDate(value, timezone)
    case 'decimal':
      // PostgreSQL and MySQL give exact text; SQLite a number, given here as text the same way.
      if (typeof value === 'number' && column.scale !== undefined)
        return value.toFixed(column.scale)
      return typeof value === 'string' ? value : String(value)
    default:
      return typeof value === 'bigint' ? Number(value) : value
  }
}

/**
 * A value as the database takes it (SQLite has no booleans; JSON goes as text; dates as the app
 * time zone's wall time, `2026-12-10 09:30:00`, on every database). Only plain values reach the
 * driver: an object or array for a column that is not JSON is an error, never SQL. @internal
 */
export function writeValue(
  column: Column | undefined,
  value: unknown,
  family: SqlFamily,
  timezone = 'UTC',
): unknown {
  if (value === null || value === undefined) return null
  if (column?.cast === 'json') return JSON.stringify(value)
  if (typeof value === 'boolean') return family === 'pgsql' ? value : value ? 1 : 0
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new ModelError(`The value for '${column?.property ?? '?'}' is an invalid Date.`)
    }
    // Whole seconds, like Laravel's 'Y-m-d H:i:s' (and timestamp columns keep whole seconds).
    return column?.cast === 'date' ? wallDate(value, timezone) : wallTime(value, timezone)
  }
  if (typeof value === 'string' || typeof value === 'bigint') return value
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return value
    throw notPlain(column, String(value))
  }
  if (value instanceof Uint8Array) return value // binary data (a Buffer)
  const kind = Array.isArray(value)
    ? 'an array'
    : typeof value === 'object'
      ? 'an object'
      : `a ${typeof value}`
  throw notPlain(column, kind)
}

function notPlain(column: Column | undefined, got: string) {
  return new ModelError(
    `The value for '${column?.property ?? '?'}' must be a plain value (text, a number, a boolean, ` +
      `a Date or null), got ${got}. Values from a request must be checked first ` +
      '(request.validated()); only JSON columns take objects and arrays.',
  )
}

/** Turns a database row (snake_case) into model fields (camelCase, with casts). @internal */
export function rowToAttributes(info: TableInfo, row: Record<string, unknown>) {
  const attributes: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(row)) {
    const column = info.byName.get(name)
    attributes[column?.property ?? camelCase(name)] = readValue(
      column,
      value,
      info.family,
      info.timezone,
    )
  }
  return attributes
}

/** Turns model fields (camelCase) into a row for the database (snake_case). @internal */
export function attributesToRow(
  info: TableInfo,
  attributes: Readonly<Record<string, unknown>>,
  modelName: string,
) {
  const row: Record<string, unknown> = {}
  for (const [property, value] of Object.entries(attributes)) {
    if (value === undefined) continue
    const column = columnOf(info, property, modelName)
    row[column.name] = writeValue(column, value, info.family, info.timezone)
  }
  return row
}

/** Now (the app's clock), to the second (timestamp columns keep whole seconds, like Laravel). @internal */
export function freshTimestamp() {
  return new Date(Math.floor(currentTime() / 1000) * 1000)
}

function readDate(value: unknown, timezone: string): unknown {
  if (value instanceof Date) return value
  if (typeof value === 'number') return new Date(value)
  if (typeof value !== 'string') return value
  // SQLite text: `2026-12-10` or `2026-12-10 09:30:00`, the app time zone's wall time unless it
  // says otherwise.
  return parseWallTime(value, timezone) ?? value
}
