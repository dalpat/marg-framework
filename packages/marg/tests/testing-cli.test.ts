/**
 * `marg test` on a copy of the starter (its example tests, its tsconfig for tests/), and Vitest
 * workers on PostgreSQL and MySQL each getting their own database copy. These run real processes
 * (the built `marg`: run `pnpm build` first).
 */
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { findTypeScriptCompiler } from '../src/cli/serve.js'
import { openDatabase } from '../src/db/connect.js'
import { settingsFor, testDatabases } from './db-helpers.js'

const margPackage = resolve(import.meta.dirname, '..')
const margCommand = join(margPackage, 'dist/cli/bin.js')
const starter = resolve(margPackage, '../../starter')
const vitestCommand = resolve(margPackage, '../../node_modules/vitest/vitest.mjs')

const folders: string[] = []

beforeAll(() => {
  if (!existsSync(margCommand)) throw new Error('Run `pnpm build` first: these tests run dist/.')
})

afterAll(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

/** A copy of the starter inside tests/ (so it finds the packages), linked to this marg. */
function copyStarter() {
  const folder = mkdtempSync(join(import.meta.dirname, '.tmp-marg-test-'))
  folders.push(folder)
  cpSync(starter, folder, {
    recursive: true,
    filter: (file) => !/node_modules|dist|\.sqlite$|\/\.env$/.test(file),
  })
  mkdirSync(join(folder, 'node_modules'))
  symlinkSync(margPackage, join(folder, 'node_modules/marg'), 'dir')
  return folder
}

/** Runs `marg test …` in the folder; gives the exit code and the output. */
function margTest(folder: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [margCommand, 'test', ...args], {
    cwd: folder,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  })
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

describe('marg test in a new app', () => {
  let folder: string

  beforeAll(() => {
    folder = copyStarter()
  })

  test("runs the starter's example tests", { timeout: 120_000 }, () => {
    const { status, output } = margTest(folder)
    // hello (1), auth (5) and the unit example (1).
    expect(output).toMatch(/Test Files\s+3 passed \(3\)/)
    expect(output).toMatch(/Tests\s+7 passed \(7\)/)
    expect(status).toBe(0)
  })

  test('passes a filter on to Vitest', { timeout: 120_000 }, () => {
    const { status, output } = margTest(folder, 'tests/feature/hello')
    expect(output).toMatch(/Tests\s+1 passed \(1\)/)
    expect(status).toBe(0)
  })

  test('a failing test fails the run, with a clear message', { timeout: 120_000 }, () => {
    writeFileSync(
      join(folder, 'tests/feature/broken.test.ts'),
      `import { test } from 'marg/testing'

test('hello is created', async ({ app }) => {
  const response = await app.getJson('/api/hello')
  response.assertCreated()
})
`,
    )
    const { status, output } = margTest(folder, 'tests/feature/broken')
    rmSync(join(folder, 'tests/feature/broken.test.ts'))
    expect(output).toContain('Expected status 201 Created, but got 200 OK.')
    expect(output).toContain('GET /api/hello → 200 OK')
    expect(output).toContain('"message": "Hello from Marg"')
    expect(output).toContain('tests/feature/broken.test.ts:5')
    expect(status).toBe(1)
  })

  test("the starter's tests type-check (tests/tsconfig.json)", { timeout: 120_000 }, () => {
    const result = spawnSync(
      process.execPath,
      [findTypeScriptCompiler(folder), '--noEmit', '--project', 'tests'],
      { cwd: folder, encoding: 'utf8' },
    )
    expect(`${result.stdout}${result.stderr}`).toBe('')
    expect(result.status).toBe(0)
  })
})

const servers = testDatabases().filter((database) => database.driver !== 'sqlite')

describe.runIf(servers.length > 0)('Vitest workers on a database server', () => {
  for (const database of servers) {
    test(`each worker gets its own ${database.driver} database`, { timeout: 120_000 }, async () => {
      const folder = mkdtempSync(join(import.meta.dirname, '.tmp-parallel-'))
      folders.push(folder)
      cpSync(join(import.meta.dirname, 'fixtures/testing-app'), folder, { recursive: true })
      writeFileSync(
        join(folder, 'vitest.config.ts'),
        `import { defineConfig } from 'vitest/config'
export default defineConfig({
  resolve: {
    alias: [{ find: /^marg\\/(.+)$/, replacement: ${JSON.stringify(join(margPackage, 'src'))} + '/$1/index.ts' }],
  },
  test: { include: ['tests/**/*.test.ts'], maxWorkers: 2, fileParallelism: true },
})
`,
      )
      mkdirSync(join(folder, 'tests'))
      for (const name of ['first', 'second']) {
        writeFileSync(
          join(folder, `tests/${name}.test.ts`),
          `import { writeFileSync } from 'node:fs'
import { DB } from 'marg/db'
import { test } from 'marg/testing'
import { User } from '../src/models/User.js'

test('${name}', async ({ app }) => {
  const started = Date.now()
  // The same unique email in both files: with one shared database, one would wait for the other.
  await User.factory().create({ email: 'same@example.com' })
  await new Promise((done) => setTimeout(done, 1500))
  await app.assertDatabaseCount('users', 1)
  const settings = DB.settings as { database: string }
  writeFileSync(${JSON.stringify(join(folder, `${name}.json`))}, JSON.stringify({ database: settings.database, started, ended: Date.now() }))
})
`,
        )
      }
      const base = `marg_parallel_${process.pid}`
      const url = new URL(database.url)
      url.pathname = `/${base}`
      const result = spawnSync(process.execPath, [vitestCommand, 'run'], {
        cwd: folder,
        encoding: 'utf8',
        env: { ...process.env, DATABASE_URL: url.toString(), NO_COLOR: '1' },
      })
      const admin = await openDatabase(settingsFor(database.url), import.meta.dirname)
      try {
        expect(`${result.stdout}${result.stderr}`).toMatch(/Tests\s+2 passed \(2\)/)
        const read = (name: string) =>
          JSON.parse(readFileSync(join(folder, `${name}.json`), 'utf8')) as {
            database: string
            started: number
            ended: number
          }
        const [first, second] = [read('first'), read('second')]
        expect([first.database, second.database].sort()).toEqual([
          `${base}_test_1`,
          `${base}_test_2`,
        ])
        // They ran at the same time.
        expect(first.started).toBeLessThan(second.ended)
        expect(second.started).toBeLessThan(first.ended)
      } finally {
        for (const worker of [1, 2]) {
          await sql`drop database if exists ${sql.id(`${base}_test_${worker}`)}`.execute(admin)
        }
        await admin.destroy()
      }
    })
  }
})
