import { sql } from 'kysely'
import { migrationsTable } from './migrator.js'
import type { AnyKysely } from './schema.js'
import { type DatabaseDriver, type SqlFamily, sqlFamily } from './settings.js'

/** Where `marg db:types` writes, relative to the app folder. */
export const typesFile = 'database/types.ts'

/** The helper types a column can use, and their definitions in the generated file. */
const helperTypes = {
  Timestamp: 'ColumnType<Date, Date | string, Date | string>',
  Numeric: 'ColumnType<string, number | string, number | string>',
  Json: 'ColumnType<JsonValue, string, string>',
} as const
type HelperType = keyof typeof helperTypes

const jsonTypes = [
  'export type JsonValue = JsonArray | JsonObject | JsonPrimitive',
  'export type JsonArray = JsonValue[]',
  'export type JsonObject = { [key: string]: JsonValue | undefined }',
  'export type JsonPrimitive = boolean | number | string | null',
]

/**
 * Reads the tables of the database and returns the text of `database/types.ts`: one interface
 * per table (`PostsTable`) with the database's own names (snake_case), and `DB`, every table by
 * name, in the shape Kysely (and kysely-codegen) uses. The `migrations` table is left out.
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
  tables.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

  const used = new Set<HelperType | 'Generated'>()
  const interfaceNames = new Map<string, string>()
  const taken = new Set(['DB', ...Object.keys(helperTypes), 'JsonValue'])
  for (const table of tables) {
    let name = `${pascalCase(table.name)}Table`
    for (let number = 2; taken.has(name); number += 1)
      name = `${pascalCase(table.name)}Table${number}`
    taken.add(name)
    interfaceNames.set(table.name, name)
  }

  const interfaces = tables.map((table) => {
    const lines = table.columns.map((column) => {
      const { type, helper } = typeScriptType(column.dataType, family)
      if (helper !== undefined) used.add(helper)
      let text = column.isNullable ? `${type} | null` : type
      if (!column.isNullable && (column.isAutoIncrementing || column.hasDefaultValue)) {
        text = `Generated<${text}>`
        used.add('Generated')
      }
      return `  ${propertyName(column.name)}: ${text}`
    })
    return [`export interface ${interfaceNames.get(table.name)} {`, ...lines, '}'].join('\n')
  })

  const helpers = (Object.keys(helperTypes) as HelperType[])
    .filter((helper) => used.has(helper))
    .map((helper) => `export type ${helper} = ${helperTypes[helper]}`)
  // `ColumnType` is only needed by the helper types.
  const imports = [
    ...(helpers.length > 0 ? ['ColumnType'] : []),
    ...(used.has('Generated') ? ['Generated'] : []),
  ]
  const sections = [
    [
      `// The tables of the database (${driver}), as \`marg db:types\` read them.`,
      '// Generated: do not edit. Run `marg db:types` after changing the database (`marg serve`',
      '// does it for you after migrations). Names are the database names (snake_case).',
    ].join('\n'),
    imports.length > 0 ? `import type { ${imports.join(', ')} } from 'marg/db'` : '',
    ...(used.has('Json') ? [jsonTypes.join('\n')] : []),
    ...(helpers.length > 0 ? [helpers.join('\n')] : []),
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
    ["declare module 'marg/db' {", '  interface DatabaseTables extends DB {}', '}'].join('\n'),
  ]
  return `${sections.filter((section) => section !== '').join('\n\n')}\n`
}

/** The TypeScript type of a column, as the app's database driver gives the value. */
function typeScriptType(
  dataType: string,
  family: SqlFamily,
): { type: string; helper?: HelperType } {
  const type = dataType.toLowerCase()
  if (family === 'sqlite') {
    // SQLite's own rules for a column's type ("affinity"); dates are stored as text.
    if (type.includes('int')) return { type: 'number' }
    if (/char|clob|text/.test(type)) return { type: 'string' }
    if (type.includes('blob')) return { type: 'Buffer' }
    if (type === '') return { type: 'unknown' }
    if (/real|floa|doub/.test(type)) return { type: 'number' }
    if (/date|time/.test(type)) return { type: 'string' }
    if (type.includes('json')) return { type: 'string' }
    return { type: 'number' }
  }
  if (family === 'pgsql') {
    if (/^(int2|int4|int8|float4|float8|oid)$/.test(type)) return { type: 'number' }
    if (type === 'numeric' || type === 'money') return { type: 'Numeric', helper: 'Numeric' }
    if (type === 'bool') return { type: 'boolean' }
    if (/^(varchar|text|bpchar|char|uuid|citext|name|time|timetz|interval|inet|cidr)$/.test(type)) {
      return { type: 'string' }
    }
    if (/^(date|timestamp|timestamptz)$/.test(type))
      return { type: 'Timestamp', helper: 'Timestamp' }
    if (type === 'json' || type === 'jsonb') return { type: 'Json', helper: 'Json' }
    if (type === 'bytea') return { type: 'Buffer' }
    return { type: 'unknown' }
  }
  // MySQL and MariaDB (mysql2 gives numbers for every integer, strings for decimals).
  if (/^(tinyint|smallint|mediumint|int|integer|bigint|float|double|real|year)$/.test(type)) {
    return { type: 'number' }
  }
  if (type === 'decimal' || type === 'numeric') return { type: 'Numeric', helper: 'Numeric' }
  if (/^(date|datetime|timestamp)$/.test(type)) return { type: 'Timestamp', helper: 'Timestamp' }
  if (type === 'json') return { type: 'Json', helper: 'Json' }
  if (/(char|text|enum|set|time)$/.test(type)) return { type: 'string' }
  if (/(blob|binary|bit)$/.test(type)) return { type: 'Buffer' }
  return { type: 'unknown' }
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
