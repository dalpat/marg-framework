/** marg/db: Database connections, migrations and the schema builder (on Kysely). */
// First, before anything that imports Nest: a linked Marg uses the app's packages.
import '../core/app-packages.js'

export type { ColumnType, Generated } from 'kysely'
export type { ColumnKind, DefaultValue, ForeignKeyAction } from './blueprint.js'
export {
  Blueprint,
  ColumnDefinition,
  ForeignIdColumnDefinition,
  ForeignKeyDefinition,
} from './blueprint.js'
export type { ColumnCast } from './columns.js'
export {
  DatabaseConfigError,
  DatabaseConnectionError,
  DatabaseError,
  MigrationError,
  MissingDatabaseError,
} from './errors.js'
export type { DatabaseCasts, DatabaseTables, TransactionOptions } from './manager.js'
export { DatabaseManager, DB } from './manager.js'
export type { Migration, MigrationDefinition } from './migration.js'
export { migration } from './migration.js'
export { Schema } from './schema.js'
export type {
  ConnectionConfig,
  ConnectionSettings,
  DatabaseConfig,
  DatabaseDriver,
} from './settings.js'
