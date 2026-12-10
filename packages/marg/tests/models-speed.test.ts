/**
 * Type-check speed with a big schema: 300 tables × 25 columns, 300 models (each with relations
 * and a policy), 600 model queries and 600 policy checks, like the 300-table case of
 * docs/research/KYSELY.md (4.4 s with raw Kysely queries on TypeScript 7). Models only know their
 * own table (and policy), so they should add little on top of reading the schema.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { findTypeScriptCompiler } from '../src/cli/serve.js'

const repo = resolve(import.meta.dirname, '../../..')
const source = resolve(import.meta.dirname, '../src')
const tables = 300
const columns = 25
const folder = join(tmpdir(), `marg-speed-${process.pid}-${Math.random().toString(36).slice(2)}`)

afterAll(() => rmSync(folder, { recursive: true, force: true }))

function writeProject(files: readonly string[]) {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'package.json'), '{ "type": "module" }\n')
  writeFileSync(
    join(folder, 'tsconfig.json'),
    JSON.stringify({
      extends: join(repo, 'tsconfig.base.json'),
      compilerOptions: {
        composite: false,
        declaration: false,
        declarationMap: false,
        noEmit: true,
        typeRoots: [join(repo, 'node_modules/@types')],
        paths: { 'marg/*': [`${source}/*/index.ts`] },
      },
      files,
    }),
  )
}

function typesFile() {
  const lines = ["import type { Generated } from 'marg/db'", '']
  const casts: string[] = []
  for (let table = 0; table < tables; table += 1) {
    lines.push(`export interface T${table}Table {`, '  id: Generated<number>')
    lines.push('  parent_id: number | null', '  published: Generated<number>')
    lines.push('  created_at: string | null')
    for (let column = 0; column < columns - 4; column += 1) {
      const type = ['string', 'number', 'string | null'][column % 3]
      lines.push(`  col_${column}: ${type}`)
    }
    lines.push('}')
    casts.push(`  t${table}: { published: 'boolean'; created_at: 'date' }`)
  }
  lines.push('export interface DB {')
  for (let table = 0; table < tables; table += 1) lines.push(`  t${table}: T${table}Table`)
  lines.push('}', 'export interface Casts {', ...casts, '}')
  lines.push("declare module 'marg/db' {")
  lines.push(
    '  interface DatabaseTables extends DB {}',
    '  interface DatabaseCasts extends Casts {}',
  )
  lines.push('}')
  return lines.join('\n')
}

function modelsFile() {
  const lines = ["import { Model, type Query } from 'marg/orm'", '']
  for (let table = 0; table < tables; table += 1) {
    const parent = table === 0 ? tables - 1 : table - 1
    const child = (table + 1) % tables
    // Each model names its policy in its extends line; the policy takes the model.
    lines.push(`export class P${table} {`)
    lines.push(`  view(_user: object, model: M${table}) { return model.id > 0 }`)
    lines.push('  create(_user: object) { return true }', '}')
    lines.push(`export class M${table} extends Model<'t${table}', P${table}> {`)
    lines.push(`  parent() { return this.belongsTo(M${parent}, 'parentId') }`)
    lines.push(`  children() { return this.hasMany(M${child}, 'parentId') }`)
    lines.push(`  scopeLive(query: Query<M${table}>) { return query.where('published', true) }`)
    lines.push('}')
  }
  return lines.join('\n')
}

function queriesFile() {
  const lines = ["import { can } from 'marg/auth'", "import * as models from './models.js'", '']
  for (let table = 0; table < tables; table += 1) {
    lines.push(
      `export async function run${table}() {`,
      `  const a = await models.M${table}.query().where('col0', 'x').where('published', true).orderBy('col1').take(5).get()`,
      `  const b = await models.M${table}.query().with('parent', 'children.parent').live().whereIn('id', [1, 2]).first()`,
      `  const checks = [await can('create', models.M${table}), b !== null && (await can('view', b))]`,
      '  return [a[0]?.col3, b?.parent?.col1, b?.children[0]?.parent?.createdAt, checks]',
      '}',
    )
  }
  return lines.join('\n')
}

function typeCheck() {
  const started = performance.now()
  const result = spawnSync(
    process.execPath,
    [findTypeScriptCompiler(repo), '--project', join(folder, 'tsconfig.json')],
    { encoding: 'utf8' },
  )
  return { seconds: (performance.now() - started) / 1000, output: result.stdout + result.stderr }
}

test('type checks stay fast with 300 tables, 300 models and 600 model queries', {
  timeout: 120_000,
}, () => {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'types.ts'), typesFile())
  writeFileSync(join(folder, 'models.ts'), modelsFile())
  writeFileSync(join(folder, 'queries.ts'), queriesFile())

  writeProject(['types.ts'])
  const schemaOnly = typeCheck()
  expect(schemaOnly.output).toBe('')

  // Marg's model layer itself (from its TypeScript source here), with one model.
  writeFileSync(
    join(folder, 'one.ts'),
    "import { Model } from 'marg/orm'\nexport class One extends Model<'t1'> {}\n",
  )
  writeProject(['types.ts', 'one.ts'])
  const oneModel = typeCheck()
  expect(oneModel.output).toBe('')

  writeProject(['types.ts', 'models.ts', 'queries.ts'])
  const withQueries = typeCheck()
  expect(withQueries.output).toBe('')

  // A typo is still caught in this big project.
  writeFileSync(
    join(folder, 'typo.ts'),
    "import { M7 } from './models.js'\nexport const typo = M7.query().where('col99', 'x')\n",
  )
  writeProject(['types.ts', 'models.ts', 'queries.ts', 'typo.ts'])
  expect(typeCheck().output).toContain(`Argument of type '"col99"' is not assignable`)

  console.log(
    `Type check (TypeScript ${process.env.npm_package_devDependencies_typescript ?? '7'}), ` +
      `${tables} tables × ${columns} columns: schema only ${schemaOnly.seconds.toFixed(1)} s; ` +
      `with marg/orm and one model ${oneModel.seconds.toFixed(1)} s; ` +
      `with ${tables} models, ${tables * 2} model queries and ${tables * 2} policy checks ` +
      `${withQueries.seconds.toFixed(1)} s.`,
  )
  // KYSELY.md: 4.4 s for this size with raw Kysely queries. Models should stay well under it.
  expect(withQueries.seconds).toBeLessThan(oneModel.seconds + 6)
})
