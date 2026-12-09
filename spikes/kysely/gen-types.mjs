// Test 1 generator: builds a fake schema + many queries, to measure Kysely type-check speed.
// Usage: node gen-types.mjs <tables> <columnsPerTable> <queries> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [tables, cols, queries, outDir] = [
  Number(process.argv[2]),
  Number(process.argv[3]),
  Number(process.argv[4]),
  process.argv[5],
]
mkdirSync(outDir, { recursive: true })

// Column kinds cycle: string, number, nullable string, nullable number, boolean-as-number
const kinds = ['string', 'number', 'string | null', 'number | null', 'number']
const colType = (k) => kinds[k % kinds.length]
const sample = (k) => (colType(k).startsWith('string') ? `'x'` : `1`)

// ---------- db.ts: what `lintel db:types` would write ----------
let db = `import type { Generated } from 'kysely'\n\n`
for (let t = 0; t < tables; t++) {
  db += `export interface Table${t} {\n  id: Generated<number>\n  ref_id: number\n`
  for (let c = 0; c < cols; c++) db += `  col_${c}: ${colType(c)}\n`
  db += `}\n`
}
db += `\nexport interface DB {\n`
for (let t = 0; t < tables; t++) db += `  t${t}: Table${t}\n`
db += `}\n`
writeFileSync(join(outDir, 'db.ts'), db)

// ---------- queries.ts: a mix of real-world query shapes ----------
const required = (t) =>
  [`ref_id: 1`, ...Array.from({ length: cols }, (_, c) => `col_${c}: ${sample(c)}`)].join(', ')

let q = `import { Kysely, SqliteDialect } from 'kysely'
import { jsonArrayFrom } from 'kysely/helpers/sqlite'
import type { DB } from './db.js'

declare const db: Kysely<DB>

// A tiny stand-in for the Lintel model layer: typed column names per table.
class Query<T extends keyof DB> {
  constructor(private table: T) {}
  where<K extends keyof DB[T] & string>(column: K, value: DB[T][K] extends infer V ? Exclude<V, null> : never) {
    void column; void value
    return this
  }
}
const model = <T extends keyof DB>(table: T) => new Query(table)

export async function run() {
`
// Optional 5th arg: only generate one query kind (0-5), to find which shape is slow.
const onlyKind = process.argv[6] === undefined ? null : Number(process.argv[6])
for (let i = 0; i < queries; i++) {
  const t = `t${i % tables}`
  const u = `t${(i + 1) % tables}`
  switch (onlyKind ?? i % 6) {
    case 0:
      q += `  const r${i} = await db.selectFrom('${t}').select(['id', 'col_0', 'col_1']).where('col_0', '=', 'x').orderBy('id', 'desc').limit(10).execute()\n  r${i}[0]?.col_0\n`
      break
    case 1:
      q += `  const r${i} = await db.selectFrom('${t}').innerJoin('${u}', '${u}.id', '${t}.ref_id').select(['${t}.id', '${u}.col_0 as other']).where('${t}.col_1', '>', 5).execute()\n  r${i}[0]?.other\n`
      break
    case 2:
      q += `  await db.insertInto('${t}').values({ ${required(t)} }).execute()\n`
      break
    case 3:
      q += `  await db.updateTable('${t}').set({ col_0: 'y' }).where('id', '=', 1).execute()\n`
      break
    case 4:
      q += `  const r${i} = await db.selectFrom('${t}').select((eb) => ['id', jsonArrayFrom(eb.selectFrom('${u}').select(['${u}.id', '${u}.col_0']).whereRef('${u}.ref_id', '=', '${t}.id')).as('children')]).execute()\n  r${i}[0]?.children[0]?.col_0\n`
      break
    case 5:
      q += `  model('${t}').where('col_0', 'x').where('col_1', 3)\n`
      break
  }
}
// One deep query: 8 joins in a row (checks for "excessively deep" type errors)
if (tables >= 9) {
  q += `  const deep = await db.selectFrom('t0')`
  for (let j = 1; j <= 8; j++) q += `.innerJoin('t${j}', 't${j}.id', 't${j - 1}.ref_id')`
  q += `.select(['t0.id', 't8.col_0 as last']).execute()\n  deep[0]?.last\n`
}
q += `}\n\nvoid SqliteDialect\n`
writeFileSync(join(outDir, 'queries.ts'), q)

// ---------- negative.ts: typos MUST fail ----------
writeFileSync(
  join(outDir, 'negative.ts'),
  `import { Kysely } from 'kysely'
import type { DB } from './db.js'
declare const db: Kysely<DB>
// @ts-expect-error wrong column name
db.selectFrom('t0').select(['col_typo'])
// @ts-expect-error wrong table name
db.selectFrom('t_typo')
// @ts-expect-error wrong value type
db.updateTable('t0').set({ col_1: 'not a number' })
`,
)
console.log(`generated ${tables} tables x ${cols} cols, ${queries} queries -> ${outDir}`)
