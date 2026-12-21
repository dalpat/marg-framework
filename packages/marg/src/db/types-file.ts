import { sql } from 'kysely'
import type { ColumnKind } from './blueprint.js'
import { type ColumnCast, kindCast, readColumns } from './columns.js'
import { migrationsTable } from './migrator.js'
import type { ReplayedTables } from './replay.js'
import type { AnyKysely } from './schema.js'
import { type DatabaseDriver, type SqlFamily, sqlFamily } from './settings.js'

/** Where `marg db:types` writes, relative to the app folder. */
export const typesFile = 'database/types.ts'

/** What the generated `Casts` interface says about a column: the type models give it. */
type CastName = 'boolean' | 'date' | 'json' | 'decimal'
const castNames: Record<ColumnCast, CastName> = {
  boolean: 'boolean',
  date: 'date',
  datetime: 'date',
  json: 'json',
  decimal: 'decimal',
}

/** One column of a generated table interface. */
interface TypeColumn {
  readonly name: string
  /** The TypeScript type, as written in the file: `Generated<number>`, `string | null`. */
  readonly type: string
  readonly cast: CastName | undefined
}

/** One table of `database/types.ts`. */
export interface TypeTable {
  readonly name: string
  readonly columns: readonly TypeColumn[]
}

/** The helper types a column can use (`Timestamp`), with their definition in the file. */
interface Helper {
  readonly definition: string
  readonly comment?: string
}

// ----- From the migrations (the default) -----

/**
 * The helper types of a file made from the migrations. They say what `DB.kysely()` gives on any
 * database, so the same file works for SQLite, PostgreSQL, MySQL and MariaDB. Models cast these
 * columns (see `Casts`), so a model always gives a boolean, a Date, the JSON value or exact text.
 */
const neutralHelpers: Readonly<Record<string, Helper>> = {
  Bool: {
    definition: 'boolean | number',
    comment: 'true/false on PostgreSQL; 1/0 on SQLite, MySQL and MariaDB. Models give a boolean.',
  },
  Numeric: {
    definition: 'string | number',
    comment: "Exact text like '10.50'; a number on SQLite. Models give the text.",
  },
  Timestamp: {
    definition: 'Date | string',
    comment: 'A Date on PostgreSQL, MySQL and MariaDB; text on SQLite. Models give a Date.',
  },
  Json: {
    definition: 'ColumnType<JsonValue, string, string>',
    comment:
      'The parsed value on PostgreSQL and MySQL; text on SQLite. Written as JSON text. Models give the value.',
  },
}

/** The TypeScript type of each column type a migration can make, for `DB.kysely()`. */
const kindTypes: Readonly<Record<ColumnKind, string>> = {
  bigIncrements: 'number',
  integer: 'number',
  bigInteger: 'number',
  unsignedBigInteger: 'number',
  string: 'string',
  text: 'string',
  mediumText: 'string',
  longText: 'string',
  boolean: 'Bool',
  decimal: 'Numeric',
  date: 'Timestamp',
  dateTime: 'Timestamp',
  timestamp: 'Timestamp',
  json: 'Json',
  uuid: 'string',
}

/** The tables of the replayed migrations, as `database/types.ts` lists them (sorted by name). */
export function typesFromMigrations(tables: ReplayedTables): TypeTable[] {
  return sortTables(
    [...tables].map(([name, columns]) => ({
      name,
      columns: columns.map((column) => {
        const cast = kindCast(column.kind)
        return {
          name: column.name,
          type: columnText(kindTypes[column.kind], column.nullable, column.generated),
          cast: cast === undefined ? undefined : castNames[cast],
        }
      }),
    })),
  )
}

/**
 * The text of `database/types.ts` from the migrations: one interface per table (`PostsTable`)
 * with the database's own names (snake_case), `DB` (every table, in the shape Kysely uses) and
 * `Casts` (the columns models turn into `boolean`, `Date`, JSON values or exact text). The same
 * migrations always give the same text, whatever the database.
 */
export function renderMigrationTypes(tables: readonly TypeTable[]): string {
  return render(tables, neutralHelpers, [
    '// The tables of the app, from the migrations in database/migrations (`marg db:types`).',
    '// Generated: do not edit, and commit it. `marg serve` updates it when a migration changes;',
    '// `marg db:types --check` fails when it is out of date. Names are the database names (snake_case).',
  ])
}

// ----- From a live database (`--from-database`) -----

/** Marks a file read from a database, so `--check` and `marg serve` leave it alone. */
const fromDatabaseMark = '`marg db:types --from-database`'

/** True when the file was read from a database (`marg db:types --from-database`). */
export function isFromDatabase(text: string) {
  return (text.split('\n', 1)[0] ?? '').includes(fromDatabaseMark)
}

/** The helper types of a file read from a database: the values its driver gives. */
const databaseHelpers: Readonly<Record<string, Helper>> = {
  Timestamp: { definition: 'ColumnType<Date, Date | string, Date | string>' },
  Numeric: { definition: 'ColumnType<string, number | string, number | string>' },
  Json: { definition: 'ColumnType<JsonValue, string, string>' },
}

/**
 * Reads the tables of a live database and returns the text of `database/types.ts`, typed as
 * that database's driver gives the values (`marg db:types --from-database`, for migrations that
 * run raw SQL). The `migrations` table is left out.
 */
export async function generateTypes(db: AnyKysely, driver: DatabaseDriver): Promise<string> {
  const family = sqlFamily(driver)
  let tables = (await db.introspection.getTables()).filter(
    (table) => !table.isView && table.name !== migrationsTable,
  )
  if (family === 'pgsql') {
    const { rows } = await sql<{ schema: string }>`select current_schema() as schema`.execute(db)
    tables = tables.filter((table) => table.schema === rows[0]?.schema)
  }
  const columnCasts = await readColumns(db, family, driver)
  const typeTables = sortTables(
    tables.map((table) => {
      const casts = new Map(
        (columnCasts.get(table.name) ?? []).map((column) => [column.name, column.cast]),
      )
      return {
        name: table.name,
        columns: table.columns.map((column) => {
          const cast = casts.get(column.name)
          return {
            name: column.name,
            type: columnText(
              typeScriptType(column.dataType, family),
              column.isNullable,
              column.isAutoIncrementing || column.hasDefaultValue,
            ),
            cast: cast === undefined ? undefined : castNames[cast],
          }
        }),
      }
    }),
  )
  return render(typeTables, databaseHelpers, [
    `// The tables of the database (${driver}), as ${fromDatabaseMark} read them.`,
    '// Generated: do not edit. Run it again after `marg migrate` (`marg db:types` without',
    '// --from-database reads the migrations instead). Names are the database names (snake_case).',
  ])
}

/** The TypeScript type of a column, as the app's database driver gives the value. */
function typeScriptType(dataType: string, family: SqlFamily): string {
  const type = dataType.toLowerCase()
  if (family === 'sqlite') {
    // SQLite's own rules for a column's type ("affinity"); dates are stored as text.
    if (type.includes('int')) return 'number'
    if (/char|clob|text/.test(type)) return 'string'
    if (type.includes('blob')) return 'Buffer'
    if (type === '') return 'unknown'
    if (/real|floa|doub/.test(type)) return 'number'
    if (/date|time/.test(type)) return 'string'
    if (type.includes('json')) return 'string'
    return 'number'
  }
  if (family === 'pgsql') {
    if (/^(int2|int4|int8|float4|float8|oid)$/.test(type)) return 'number'
    if (type === 'numeric' || type === 'money') return 'Numeric'
    if (type === 'bool') return 'boolean'
    if (/^(varchar|text|bpchar|char|uuid|citext|name|time|timetz|interval|inet|cidr)$/.test(type)) {
      return 'string'
    }
    if (/^(date|timestamp|timestamptz)$/.test(type)) return 'Timestamp'
    if (type === 'json' || type === 'jsonb') return 'Json'
    if (type === 'bytea') return 'Buffer'
    return 'unknown'
  }
  // MySQL and MariaDB (mysql2 gives numbers for every integer, strings for decimals).
  if (/^(tinyint|smallint|mediumint|int|integer|bigint|float|double|real|year)$/.test(type)) {
    return 'number'
  }
  if (type === 'decimal' || type === 'numeric') return 'Numeric'
  if (/^(date|datetime|timestamp)$/.test(type)) return 'Timestamp'
  if (type === 'json') return 'Json'
  if (/(char|text|enum|set|time)$/.test(type)) return 'string'
  if (/(blob|binary|bit)$/.test(type)) return 'Buffer'
  return 'unknown'
}

// ----- Checking a file against the migrations (`--check`) -----

/**
 * What differs between `database/types.ts` (its text) and the tables the migrations make, one
 * line per table or column: `posts.slug: missing from types.ts`. Empty when they agree.
 */
export function typesDifferences(text: string, expected: readonly TypeTable[]): string[] {
  const interfaces = new Map<string, Map<string, string>>()
  for (const match of text.matchAll(/^export interface (\w+) \{\n([\s\S]*?)^\}/gm)) {
    const properties = new Map<string, string>()
    for (const line of (match[2] ?? '').split('\n')) {
      const property = /^ {2}('(?:[^'\\]|\\.)*'|[\w$]+): (.+)$/.exec(line)
      if (property?.[1] !== undefined && property[2] !== undefined) {
        properties.set(unquote(property[1]), property[2])
      }
    }
    interfaces.set(match[1] as string, properties)
  }
  const tableInterfaces = interfaces.get('DB') ?? new Map<string, string>()

  const differences: string[] = []
  const expectedNames = new Set(expected.map((table) => table.name))
  for (const table of expected) {
    const interfaceName = tableInterfaces.get(table.name)
    const columns = interfaceName === undefined ? undefined : interfaces.get(interfaceName)
    if (columns === undefined) {
      differences.push(`${table.name}: missing from types.ts`)
      continue
    }
    const expectedColumns = new Set(table.columns.map((column) => column.name))
    for (const column of table.columns) {
      const found = columns.get(column.name)
      if (found === undefined)
        differences.push(`${table.name}.${column.name}: missing from types.ts`)
      else if (found !== column.type) {
        differences.push(
          `${table.name}.${column.name}: types.ts has \`${found}\`, the migrations give \`${column.type}\``,
        )
      }
    }
    for (const name of columns.keys()) {
      if (!expectedColumns.has(name)) {
        differences.push(`${table.name}.${name}: in types.ts, but not in the migrations`)
      }
    }
  }
  for (const name of tableInterfaces.keys()) {
    if (!expectedNames.has(name))
      differences.push(`${name}: in types.ts, but not in the migrations`)
  }
  return differences
}

function unquote(name: string) {
  return name.startsWith("'") ? name.slice(1, -1).replace(/\\(.)/g, '$1') : name
}

// ----- Writing the file -----

const jsonTypes = [
  'export type JsonValue = JsonArray | JsonObject | JsonPrimitive',
  'export type JsonArray = JsonValue[]',
  'export type JsonObject = { [key: string]: JsonValue | undefined }',
  'export type JsonPrimitive = boolean | number | string | null',
]

function columnText(type: string, nullable: boolean, generated: boolean) {
  if (nullable) return `${type} | null`
  return generated ? `Generated<${type}>` : type
}

function sortTables(tables: TypeTable[]) {
  return tables.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

function render(
  tables: readonly TypeTable[],
  helpers: Readonly<Record<string, Helper>>,
  header: readonly string[],
): string {
  const types = tables.flatMap((table) => table.columns.map((column) => column.type))
  const uses = (name: string) =>
    types.some((type) => new RegExp(`(^|[<| ])${name}([>| ]|$)`).test(type))
  const usedHelpers = Object.keys(helpers).filter(uses)
  const generated = types.some((type) => type.startsWith('Generated<'))

  const interfaceNames = new Map<string, string>()
  const taken = new Set(['DB', 'Casts', 'JsonValue', ...Object.keys(helpers)])
  for (const table of tables) {
    let name = `${pascalCase(table.name)}Table`
    for (let number = 2; taken.has(name); number += 1)
      name = `${pascalCase(table.name)}Table${number}`
    taken.add(name)
    interfaceNames.set(table.name, name)
  }

  const interfaces = tables.map((table) =>
    [
      `export interface ${interfaceNames.get(table.name)} {`,
      ...table.columns.map((column) => `  ${propertyName(column.name)}: ${column.type}`),
      '}',
    ].join('\n'),
  )

  // `ColumnType` is only needed by the helper types.
  const needsColumnType = usedHelpers.some((name) =>
    helpers[name]?.definition.startsWith('ColumnType<'),
  )
  const imports = [...(needsColumnType ? ['ColumnType'] : []), ...(generated ? ['Generated'] : [])]
  const sections = [
    header.join('\n'),
    imports.length > 0 ? `import type { ${imports.join(', ')} } from 'marg/db'` : '',
    usedHelpers.includes('Json') ? jsonTypes.join('\n') : '',
    usedHelpers
      .map((name) => {
        const helper = helpers[name] as Helper
        const line = `export type ${name} = ${helper.definition}`
        return helper.comment === undefined ? line : `/** ${helper.comment} */\n${line}`
      })
      .join('\n'),
    ...interfaces,
    [
      '/** Every table, by name. */',
      tables.length === 0 ? 'export interface DB {}' : 'export interface DB {',
      ...(tables.length === 0
        ? []
        : [
            ...tables.map(
              (table) => `  ${propertyName(table.name)}: ${interfaceNames.get(table.name)}`,
            ),
            '}',
          ]),
    ].join('\n'),
    castsInterface(tables),
    [
      "declare module 'marg/db' {",
      '  interface DatabaseTables extends DB {}',
      '  interface DatabaseCasts extends Casts {}',
      '}',
    ].join('\n'),
  ]
  return `${sections.filter((section) => section !== '').join('\n\n')}\n`
}

/** `Casts`: per table, the columns models give as `boolean`, `Date`, a JSON value or exact text. */
function castsInterface(tables: readonly TypeTable[]) {
  const lines = [
    '/** The columns models cast: to boolean, to Date (date), from JSON (json), to exact text (decimal). */',
  ]
  const entries = tables.flatMap((table) => {
    const casts = table.columns.filter((column) => column.cast !== undefined)
    if (casts.length === 0) return []
    return [
      `  ${propertyName(table.name)}: {`,
      ...casts.map((column) => `    ${propertyName(column.name)}: '${column.cast}'`),
      '  }',
    ]
  })
  if (entries.length === 0) return [...lines, 'export interface Casts {}'].join('\n')
  return [...lines, 'export interface Casts {', ...entries, '}'].join('\n')
}

function pascalCase(name: string) {
  const words = name.split(/[^A-Za-z0-9]+/).filter((word) => word !== '')
  const result = words.map((word) => word[0]?.toUpperCase() + word.slice(1)).join('')
  return /^[A-Za-z]/.test(result) ? result : `T${result}`
}

function propertyName(name: string) {
  return /^[A-Za-z_$][\w$]*$/.test(name)
    ? name
    : `'${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}
