import type { Schema } from './schema.js'

const migrationMark = Symbol.for('marg.migration')

/** What a migration does (`up`) and how to undo it (`down`, used by `marg migrate:rollback`). */
export interface MigrationDefinition {
  /** Makes the change: create or change tables. */
  readonly up: (schema: Schema) => unknown
  /** Undoes `up`, so `marg migrate:rollback` can take the change back. */
  readonly down: (schema: Schema) => unknown
}

/** What a migration file exports: made by `migration()`. */
export interface Migration extends MigrationDefinition {
  readonly [migrationMark]: true
}

/**
 * Describes one migration. Each file in `database/migrations/` exports one:
 *
 * ```ts
 * // database/migrations/2026_12_10_120000_create_posts_table.ts
 * import { migration } from 'marg/db'
 *
 * export default migration({
 *   up: (schema) =>
 *     schema.create('posts', (table) => {
 *       table.id()
 *       table.foreignId('user_id').constrained().cascadeOnDelete()
 *       table.string('title')
 *       table.timestamps()
 *     }),
 *
 *   down: (schema) => schema.drop('posts'),
 * })
 * ```
 */
export function migration(definition: MigrationDefinition): Migration {
  return { [migrationMark]: true, up: definition.up, down: definition.down }
}

/** @internal */
export function isMigration(value: unknown): value is Migration {
  return typeof value === 'object' && value !== null && migrationMark in value
}
