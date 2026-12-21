import type { ColumnDefinitionBuilder, ForeignKeyConstraintBuilder } from 'kysely'
import type { ColumnState, ForeignKeyState } from './blueprint.js'
import { MigrationError } from './errors.js'
import type { SqlFamily } from './settings.js'

/**
 * The SQL type of a column on each database. Close to Laravel's grammars, so a Laravel developer
 * finds the tables they expect.
 */
export function columnType(column: ColumnState, family: SqlFamily): string {
  const unsigned = family === 'mysql' && column.unsigned ? ' unsigned' : ''
  switch (column.kind) {
    case 'bigIncrements':
      return { pgsql: 'bigserial', mysql: 'bigint unsigned', sqlite: 'integer' }[family]
    case 'string':
      return family === 'sqlite' ? 'varchar' : `varchar(${positive(column, column.length)})`
    case 'text':
      return 'text'
    case 'mediumText':
      return family === 'mysql' ? 'mediumtext' : 'text'
    case 'longText':
      return family === 'mysql' ? 'longtext' : 'text'
    case 'integer':
      return family === 'mysql' ? `int${unsigned}` : 'integer'
    case 'bigInteger':
      return family === 'sqlite' ? 'integer' : `bigint${unsigned}`
    case 'unsignedBigInteger':
      return { pgsql: 'bigint', mysql: 'bigint unsigned', sqlite: 'integer' }[family]
    case 'boolean':
      return family === 'pgsql' ? 'boolean' : 'tinyint(1)'
    case 'decimal':
      // SQLite keeps the declared size, so models know the digits after the point.
      return family === 'sqlite'
        ? `numeric(${positive(column, column.precision)}, ${column.scale ?? 2})`
        : `decimal(${positive(column, column.precision)}, ${column.scale ?? 2})${unsigned}`
    case 'date':
      return 'date'
    case 'dateTime':
      return { pgsql: 'timestamp(0) without time zone', mysql: 'datetime', sqlite: 'datetime' }[
        family
      ]
    case 'timestamp':
      return { pgsql: 'timestamp(0) without time zone', mysql: 'timestamp', sqlite: 'datetime' }[
        family
      ]
    case 'uuid':
      return { pgsql: 'uuid', mysql: 'char(36)', sqlite: 'text' }[family]
    case 'json':
      // SQLite has no JSON type, but keeps the declared name, so models know to parse the text.
      return 'json'
  }
}

function positive(column: ColumnState, value: number | undefined) {
  if (value === undefined || !Number.isInteger(value) || value < 1) {
    throw new MigrationError(
      `The column '${column.name}' needs a size of 1 or more, got ${String(value)}.`,
    )
  }
  return value
}

/** NOT NULL, the default and the primary key of a column, the way each database wants them. */
export function columnModifiers(
  builder: ColumnDefinitionBuilder,
  column: ColumnState,
  family: SqlFamily,
): ColumnDefinitionBuilder {
  if (column.kind === 'bigIncrements') {
    if (family === 'pgsql') return builder.primaryKey()
    if (family === 'mysql') return builder.notNull().autoIncrement().primaryKey()
    return builder.notNull().primaryKey().autoIncrement()
  }
  let result = builder
  if (!column.nullable) result = result.notNull()
  if (column.default !== undefined) result = result.defaultTo(defaultValue(column, family))
  if (column.primary === true) result = result.primaryKey()
  return result
}

/** A default value as the database stores it: booleans are 1 or 0 outside PostgreSQL. */
export function defaultValue(column: ColumnState, family: SqlFamily) {
  const value = column.default?.value ?? null
  if (typeof value === 'boolean') return family === 'pgsql' ? value : value ? 1 : 0
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new MigrationError(`The default of '${column.name}' must be a finite number.`)
  }
  return value
}

/** `on delete …` and `on update …` of a foreign key. */
export function foreignKeyActions(builder: ForeignKeyConstraintBuilder, foreign: ForeignKeyState) {
  let result = builder
  if (foreign.onDelete !== undefined) result = result.onDelete(foreign.onDelete)
  if (foreign.onUpdate !== undefined) result = result.onUpdate(foreign.onUpdate)
  return result
}

/** The clear error for a NOT NULL column without a default, on a table that may have rows. */
export function notNullWithoutDefault(table: string, column: string) {
  return new MigrationError(
    `Cannot add the column '${column}' to '${table}': it is NOT NULL and has no default, so ` +
      'the rows already in the table would have no value. Add a default ' +
      `(table.string('${column}').default('…')) or make it nullable (.nullable()).`,
  )
}
