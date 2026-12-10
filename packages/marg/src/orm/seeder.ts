import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { AppCode } from '../core/discovery.js'

/**
 * Seeders fill the database with data, like Laravel's. `marg db:seed` runs
 * `database/seeders/DatabaseSeeder.ts` (or the one you name), in one transaction.
 *
 * ```ts
 * // database/seeders/DatabaseSeeder.ts
 * export default seeder(async ({ call }) => {
 *   await User.factory().count(10).create()
 *   await call(PostSeeder)
 * })
 * ```
 */

const seederMark = Symbol.for('marg.seeder')

/** What a seeder's function gets. */
export interface SeederContext {
  /** Runs other seeders, one after the other: `await call(UserSeeder, PostSeeder)`. */
  call(...seeders: Seeder[]): Promise<void>
}

/** A seeder: made by `seeder()`, the default export of a file in `database/seeders/`. */
export interface Seeder {
  readonly [seederMark]: true
  /** Runs the seeder (and the seeders it calls). */
  run(): Promise<void>
}

/** Tells `marg db:seed` what runs, for its output. @internal */
export interface SeederReporter {
  /** The file name of a seeder, like `PostSeeder`. */
  nameOf(seeder: Seeder): string
  running(name: string): void
  done(name: string, milliseconds: number): void
}

let reporter: SeederReporter | undefined

/** Describes a seeder. */
export function seeder(run: (context: SeederContext) => unknown): Seeder {
  const self: Seeder = {
    [seederMark]: true,
    run: async () => {
      await run({ call: callSeeders })
    },
  }
  return self
}

/** @internal */
export function isSeeder(value: unknown): value is Seeder {
  return typeof value === 'object' && value !== null && seederMark in value
}

async function callSeeders(...seeders: Seeder[]) {
  for (const seeder of seeders) await runSeeder(seeder)
}

/** Runs a seeder and reports it (`marg db:seed` prints a line before and after). @internal */
export async function runSeeder(seeder: Seeder, report: SeederReporter | undefined = reporter) {
  const before = reporter
  reporter = report
  try {
    const name = report?.nameOf(seeder) ?? 'Seeder'
    report?.running(name)
    const started = performance.now()
    await seeder.run()
    report?.done(name, performance.now() - started)
  } finally {
    reporter = before
  }
}

/**
 * Loads `database/seeders/<name>` (default `DatabaseSeeder`), and the names of every seeder there
 * (so a seeder that calls another one can be printed by name). @internal
 */
export async function findSeeder(code: AppCode, name = 'DatabaseSeeder') {
  const folder = join(code.directory, 'database', 'seeders')
  const files = existsSync(folder)
    ? readdirSync(folder).filter(
        (file) => file.endsWith(code.extension) && !file.endsWith(`.d${code.extension}`),
      )
    : []
  const file = files.find((candidate) => candidate === `${name}${code.extension}`)
  if (file === undefined) {
    const known = files.map((candidate) => candidate.slice(0, -code.extension.length))
    throw new Error(
      `There is no seeder database/seeders/${name}${code.extension}.` +
        (known.length > 0 ? ` The seeders are: ${known.join(', ')}.` : '') +
        ` Create one with \`marg make:seeder ${name}\`.`,
    )
  }

  const names = new Map<Seeder, string>()
  let wanted: Seeder | undefined
  for (const candidate of files) {
    const exports: { default?: unknown } = await import(pathToFileURL(join(folder, candidate)).href)
    const seederOfFile = exports.default
    if (!isSeeder(seederOfFile)) {
      if (candidate === file) {
        throw new Error(
          `database/seeders/${candidate} must end with \`export default seeder(async () => { … })\` (from 'marg/orm').`,
        )
      }
      continue
    }
    names.set(seederOfFile, candidate.slice(0, -code.extension.length))
    if (candidate === file) wanted = seederOfFile
  }
  return { seeder: wanted as Seeder, names }
}
