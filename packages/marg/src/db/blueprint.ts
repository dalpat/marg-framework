/**
 * The table builder a migration gets in `schema.create('posts', (table) => …)` and
 * `schema.table('posts', (table) => …)`, like Laravel's Blueprint. It only records what the
 * migration asks for; `Schema` turns that into SQL for the database in use.
 */

/** The column types Marg knows. Each database gets its own SQL type (see `columnType`). */
export type ColumnKind =
  | 'bigIncrements'
  | 'string'
  | 'text'
  | 'mediumText'
  | 'longText'
  | 'integer'
  | 'bigInteger'
  | 'unsignedBigInteger'
  | 'boolean'
  | 'decimal'
  | 'date'
  | 'dateTime'
  | 'timestamp'
  | 'json'
  | 'uuid'

/** A value a column can have as its default. */
export type DefaultValue = string | number | boolean | null

/** What happens to a row when the row it points to is deleted or its key changes. */
export type ForeignKeyAction = 'cascade' | 'restrict' | 'set null' | 'no action'

/** @internal */
export interface ColumnState {
  name: string
  kind: ColumnKind
  length?: number
  precision?: number
  scale?: number
  nullable: boolean
  unsigned: boolean
  default?: { value: DefaultValue }
  unique?: { name: string | undefined }
  index?: { name: string | undefined }
  /** The table's primary key (`table.string('id').primary()`). Only in `schema.create`. */
  primary?: boolean
  change: boolean
  foreign?: ForeignKeyState
}

/** @internal */
export interface ForeignKeyState {
  name: string | undefined
  columns: string[]
  table: string | undefined
  references: string[]
  onDelete?: ForeignKeyAction
  onUpdate?: ForeignKeyAction
}

/** @internal What a migration asked for, in order. Column modifiers are expanded at the end. */
export type TableCommand =
  | { kind: 'addColumn'; column: ColumnState }
  | { kind: 'changeColumn'; column: ColumnState }
  | { kind: 'renameColumn'; from: string; to: string }
  | { kind: 'dropColumn'; columns: string[] }
  | { kind: 'addIndex'; unique: boolean; name: string; columns: string[] }
  | { kind: 'dropIndex'; unique: boolean; name: string; columns: string[] | undefined }
  | { kind: 'addForeign'; foreign: ForeignKeyState; name: string; table: string }
  | { kind: 'dropForeign'; name: string; columns: string[] | undefined }

type Entry =
  | { kind: 'column'; column: ColumnState }
  | { kind: 'foreign'; foreign: ForeignKeyState }
  | { kind: 'command'; command: TableCommand }

/** A column being added or changed. Each method returns the column, so calls chain. */
export class ColumnDefinition {
  /** @internal */
  constructor(protected readonly state: ColumnState) {}

  /** The column may be empty (`NULL`). Columns are `NOT NULL` unless you say so. */
  nullable(nullable = true) {
    this.state.nullable = nullable
    return this
  }

  /** The value a new row gets when it does not give one: `.default(false)`, `.default('draft')`. */
  default(value: DefaultValue) {
    this.state.default = { value }
    return this
  }

  /** No two rows may have the same value. The index is named like `users_email_unique`. */
  unique(name?: string) {
    this.state.unique = { name }
    return this
  }

  /**
   * Makes this column the table's primary key, for a key that is not `table.id()`:
   * `table.string('id').primary()`. Only when the table is created (`schema.create`).
   */
  primary() {
    this.state.primary = true
    return this
  }

  /** Adds an index for faster lookups, named like `posts_title_index`. */
  index(name?: string) {
    this.state.index = { name }
    return this
  }

  /** MySQL and MariaDB: no negative numbers. The other databases ignore it. */
  unsigned() {
    this.state.unsigned = true
    return this
  }

  /**
   * Changes an existing column to this definition (in `schema.table`). Give the full new
   * definition, with every modifier to keep, like Laravel: `table.string('title', 500).nullable().change()`.
   */
  change() {
    this.state.change = true
    return this
  }
}

/** The column of `table.foreignId('user_id')`: `.constrained()` adds the foreign key. */
export class ForeignIdColumnDefinition extends ColumnDefinition {
  /**
   * Points the column at another table's `id`. The table is guessed from the column name, like
   * Laravel: `user_id` points to `users`. Give it when the guess is wrong: `.constrained('authors')`.
   */
  constrained(table?: string, column = 'id', name?: string) {
    const foreign: ForeignKeyState = {
      name,
      columns: [this.state.name],
      table: table ?? guessTable(this.state.name, column),
      references: [column],
    }
    this.state.foreign = foreign
    return new ForeignKeyDefinition(foreign)
  }
}

/** A foreign key: `table.foreign('user_id').references('id').on('users').cascadeOnDelete()`. */
export class ForeignKeyDefinition {
  /** @internal */
  constructor(private readonly state: ForeignKeyState) {}

  /** The column(s) in the other table, usually `'id'`. */
  references(columns: string | readonly string[]) {
    this.state.references = list(columns)
    return this
  }

  /** The other table. */
  on(table: string) {
    this.state.table = table
    return this
  }

  /** What happens to this row when the row it points to is deleted. */
  onDelete(action: ForeignKeyAction) {
    this.state.onDelete = action
    return this
  }

  /** What happens to this row when the key of the row it points to changes. */
  onUpdate(action: ForeignKeyAction) {
    this.state.onUpdate = action
    return this
  }

  /** Delete this row when the row it points to is deleted. */
  cascadeOnDelete() {
    return this.onDelete('cascade')
  }

  /** Refuse to delete the row this row points to. */
  restrictOnDelete() {
    return this.onDelete('restrict')
  }

  /** Empty this column when the row it points to is deleted (the column must be nullable). */
  nullOnDelete() {
    return this.onDelete('set null')
  }

  /** Do nothing special when the row it points to is deleted (the database's default check). */
  noActionOnDelete() {
    return this.onDelete('no action')
  }

  /** Follow a change of the key of the row this row points to. */
  cascadeOnUpdate() {
    return this.onUpdate('cascade')
  }

  /** Refuse to change the key of the row this row points to. */
  restrictOnUpdate() {
    return this.onUpdate('restrict')
  }
}

/**
 * The columns and indexes of one table. Names are the database's own: use snake_case, like
 * `table.foreignId('author_id')`.
 */
export class Blueprint {
  private readonly entries: Entry[] = []

  /** @internal */
  constructor(readonly tableName: string) {}

  // ----- Columns -----

  /** An auto-incrementing big integer primary key, named `id` (Laravel's `$table->id()`). */
  id(name = 'id') {
    return this.column(name, 'bigIncrements')
  }

  /** Text up to `length` characters (default 255): `varchar(255)`. */
  string(name: string, length = 255) {
    return this.column(name, 'string', { length })
  }

  /**
   * A UUID, as text (Laravel's `$table->uuid()`): `uuid` on PostgreSQL, `char(36)` on MySQL,
   * `text` on SQLite. Fill it yourself, for example with `crypto.randomUUID()`.
   */
  uuid(name: string) {
    return this.column(name, 'uuid')
  }

  /** Long text (MySQL: up to 64 KB). */
  text(name: string) {
    return this.column(name, 'text')
  }

  /** Longer text (MySQL: up to 16 MB; other databases: `text`). */
  mediumText(name: string) {
    return this.column(name, 'mediumText')
  }

  /** The longest text (MySQL: up to 4 GB; other databases: `text`). */
  longText(name: string) {
    return this.column(name, 'longText')
  }

  /** A whole number (32 bits). */
  integer(name: string) {
    return this.column(name, 'integer')
  }

  /** A big whole number (64 bits). */
  bigInteger(name: string) {
    return this.column(name, 'bigInteger')
  }

  /** `true` or `false`. SQLite, MySQL and MariaDB store it as 1 or 0. */
  boolean(name: string) {
    return this.column(name, 'boolean')
  }

  /** An exact decimal number, like money: `table.decimal('price', 8, 2)` holds 999999.99. */
  decimal(name: string, precision = 8, scale = 2) {
    return this.column(name, 'decimal', { precision, scale })
  }

  /** A date without a time. */
  date(name: string) {
    return this.column(name, 'date')
  }

  /** A date and time. */
  dateTime(name: string) {
    return this.column(name, 'dateTime')
  }

  /** A date and time (MySQL's `timestamp` type; the same as `dateTime` on the others). */
  timestamp(name: string) {
    return this.column(name, 'timestamp')
  }

  /** JSON data. SQLite stores it as text. */
  json(name: string) {
    return this.column(name, 'json')
  }

  /**
   * A column that points to another table's `id` (the same type as `table.id()`). Add
   * `.constrained()` to make it a foreign key: `table.foreignId('user_id').constrained()`.
   */
  foreignId(name: string) {
    const state = this.columnState(name, 'unsignedBigInteger', {})
    this.entries.push({ kind: 'column', column: state })
    return new ForeignIdColumnDefinition(state)
  }

  /** Two nullable timestamp columns, `created_at` and `updated_at`. */
  timestamps() {
    this.timestamp('created_at').nullable()
    this.timestamp('updated_at').nullable()
  }

  // ----- Indexes and foreign keys -----

  /** Adds an index on one or more columns, named like `posts_title_index`. */
  index(columns: string | readonly string[], name?: string) {
    const names = list(columns)
    this.command({
      kind: 'addIndex',
      unique: false,
      name: name ?? indexName(this.tableName, names, 'index'),
      columns: names,
    })
  }

  /** No two rows may have the same values in these columns. Named like `users_email_unique`. */
  unique(columns: string | readonly string[], name?: string) {
    const names = list(columns)
    this.command({
      kind: 'addIndex',
      unique: true,
      name: name ?? indexName(this.tableName, names, 'unique'),
      columns: names,
    })
  }

  /** A foreign key on existing columns: `table.foreign('user_id').references('id').on('users')`. */
  foreign(columns: string | readonly string[], name?: string) {
    const foreign: ForeignKeyState = {
      name,
      columns: list(columns),
      table: undefined,
      references: ['id'],
    }
    this.entries.push({ kind: 'foreign', foreign })
    return new ForeignKeyDefinition(foreign)
  }

  // ----- Changes to an existing table (in `schema.table`) -----

  /** Renames a column. */
  renameColumn(from: string, to: string) {
    this.command({ kind: 'renameColumn', from, to })
  }

  /** Drops one or more columns: `table.dropColumn('votes')`, `table.dropColumn(['a', 'b'])`. */
  dropColumn(columns: string | readonly string[], ...more: string[]) {
    this.command({ kind: 'dropColumn', columns: [...list(columns), ...more] })
  }

  /** Drops `created_at` and `updated_at`. */
  dropTimestamps() {
    this.dropColumn(['created_at', 'updated_at'])
  }

  /** Drops an index, by name or by its columns: `table.dropIndex(['title'])` drops `posts_title_index`. */
  dropIndex(nameOrColumns: string | readonly string[]) {
    this.dropAnIndex(nameOrColumns, false)
  }

  /** Drops a unique index, by name or by its columns: `table.dropUnique(['email'])`. */
  dropUnique(nameOrColumns: string | readonly string[]) {
    this.dropAnIndex(nameOrColumns, true)
  }

  /** Drops a foreign key, by name or by its columns: `table.dropForeign(['user_id'])`. */
  dropForeign(nameOrColumns: string | readonly string[]) {
    const columns = typeof nameOrColumns === 'string' ? undefined : list(nameOrColumns)
    const name =
      columns === undefined
        ? (nameOrColumns as string)
        : indexName(this.tableName, columns, 'foreign')
    this.command({ kind: 'dropForeign', name, columns })
  }

  // ----- Internal -----

  /**
   * @internal What the migration asked for, in order. A column's `.unique()`, `.index()` and
   * `.constrained()` become their own commands right after the column.
   */
  commands(): TableCommand[] {
    const commands: TableCommand[] = []
    for (const entry of this.entries) {
      if (entry.kind === 'command') {
        commands.push(entry.command)
      } else if (entry.kind === 'foreign') {
        commands.push(this.foreignCommand(entry.foreign))
      } else {
        const column = entry.column
        commands.push({ kind: column.change ? 'changeColumn' : 'addColumn', column })
        for (const [modifier, unique] of [
          [column.unique, true],
          [column.index, false],
        ] as const) {
          if (modifier === undefined) continue
          commands.push({
            kind: 'addIndex',
            unique,
            name:
              modifier.name ??
              indexName(this.tableName, [column.name], unique ? 'unique' : 'index'),
            columns: [column.name],
          })
        }
        if (column.foreign !== undefined) commands.push(this.foreignCommand(column.foreign))
      }
    }
    return commands
  }

  private foreignCommand(foreign: ForeignKeyState): TableCommand {
    if (foreign.table === undefined) {
      throw new Error(
        `The foreign key on ${this.tableName}.${foreign.columns.join(', ')} needs the other table: ` +
          `table.foreign('${foreign.columns[0]}').references('id').on('users')`,
      )
    }
    return {
      kind: 'addForeign',
      foreign,
      table: foreign.table,
      name: foreign.name ?? indexName(this.tableName, foreign.columns, 'foreign'),
    }
  }

  private dropAnIndex(nameOrColumns: string | readonly string[], unique: boolean) {
    const columns = typeof nameOrColumns === 'string' ? undefined : list(nameOrColumns)
    const name =
      columns === undefined
        ? (nameOrColumns as string)
        : indexName(this.tableName, columns, unique ? 'unique' : 'index')
    this.command({ kind: 'dropIndex', unique, name, columns })
  }

  private column(name: string, kind: ColumnKind, sizes: Partial<ColumnState> = {}) {
    const state = this.columnState(name, kind, sizes)
    this.entries.push({ kind: 'column', column: state })
    return new ColumnDefinition(state)
  }

  private columnState(name: string, kind: ColumnKind, sizes: Partial<ColumnState>): ColumnState {
    return { name, kind, nullable: false, unsigned: false, change: false, ...sizes }
  }

  private command(command: TableCommand) {
    this.entries.push({ kind: 'command', command })
  }
}

/** Laravel's index names: `posts_user_id_foreign`, `users_email_unique`, `posts_title_index`. */
export function indexName(table: string, columns: readonly string[], type: string) {
  return `${table}_${columns.join('_')}_${type}`.toLowerCase().replace(/[-.]/g, '_')
}

function list(columns: string | readonly string[]) {
  return typeof columns === 'string' ? [columns] : [...columns]
}

/** `user_id` → `users`, `category_id` → `categories` (Laravel's guess for `constrained()`). */
function guessTable(columnName: string, referencedColumn: string) {
  const suffix = `_${referencedColumn}`
  const base = columnName.endsWith(suffix) ? columnName.slice(0, -suffix.length) : columnName
  return plural(base)
}

const irregularPlurals: Readonly<Record<string, string>> = {
  person: 'people',
  man: 'men',
  woman: 'women',
  child: 'children',
}

/** A simple English plural for the last word of a snake_case name. */
export function plural(name: string) {
  const parts = name.split('_')
  const word = parts.pop() ?? ''
  let result: string
  if (word in irregularPlurals) result = irregularPlurals[word] as string
  else if (/[^aeiou]y$/.test(word)) result = `${word.slice(0, -1)}ies`
  else if (/(s|x|z|ch|sh)$/.test(word)) result = `${word}es`
  else result = `${word}s`
  return [...parts, result].join('_')
}
