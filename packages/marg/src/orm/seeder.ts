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
