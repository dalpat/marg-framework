/**
 * The database commands: `make:migration`, `migrate`, `migrate:status`, `migrate:rollback`,
 * `migrate:fresh` and `db:types`. They work like Laravel's `artisan` commands.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { createInterface } from 'node:readline/promises'
import type { AnyKysely } from '../db/schema.js'
import type { ConnectionSettings } from '../db/settings.js'
import { type CommandApp, loadCommandApp } from './app-source.js'
import { databaseChanged } from './database-changed.js'

export interface DatabaseCommandOptions {
  /** The app folder (where the command runs). */
  readonly appFolder: string
  /** Where to print. Default: the console. */
  readonly log?: (line: string) => void
  /**
   * Asks a yes/no question. Default: ask on a terminal; without one (CI, a deploy script), the
   * default answer is used, like Laravel's `--no-interaction`.
   */
  readonly confirm?: (question: string, defaultAnswer: boolean) => Promise<boolean>
  /** `--force`: no questions. Runs in production, and creates a missing database. */
  readonly force?: boolean
}

/** `marg migrate`: runs the migrations that have not run yet. Returns the exit code. */
export async function migrate(options: DatabaseCommandOptions): Promise<number> {
  const { log, app } = await prepare(options, 'migrate')
  if (!(await confirmInProduction(app, options))) return 1
  return withDatabase(app, options, { offerToCreate: true }, async (db, settings) => {
    const { Migrator, findMigrationFiles } = await import('../db/migrator.js')
    const migrator = new Migrator(db, settings, findMigrationFiles(app.code))
    const ran = await runningMigrations(log, 'Running migrations.', (report) =>
      migrator.migrate(report),
    )
    if (ran.length === 0) log('\n  Nothing to migrate.\n')
    else databaseChanged(app.folder)
    return 0
  })
}

/** `marg migrate:status`: which migrations ran, in which batch, and which are pending. */
export async function migrateStatus(options: DatabaseCommandOptions): Promise<number> {
  const { log, app } = await prepare(options, 'migrate:status')
  return withDatabase(app, options, { offerToCreate: false }, async (db, settings) => {
    const { Migrator, findMigrationFiles } = await import('../db/migrator.js')
    const statuses = await new Migrator(db, settings, findMigrationFiles(app.code)).status()
    if (statuses.length === 0) {
      log('\n  No migrations found in database/migrations.\n')
      return 0
    }
    log('')
    log(line('Migration name', 'Batch / Status'))
    for (const status of statuses) {
      const state =
        status.batch === undefined
          ? 'Pending'
          : `[${status.batch}] Ran${status.fileMissing ? ' (file missing)' : ''}`
      log(line(status.name, state))
    }
    log('')
    return 0
  })
}

/** `marg migrate:rollback`: undoes the last batch, or with `steps` the last N migrations. */
export async function migrateRollback(
  options: DatabaseCommandOptions & { readonly steps?: number },
): Promise<number> {
  const { log, app } = await prepare(options, 'migrate:rollback')
  if (!(await confirmInProduction(app, options))) return 1
  return withDatabase(app, options, { offerToCreate: false }, async (db, settings) => {
    const { Migrator, findMigrationFiles } = await import('../db/migrator.js')
    const migrator = new Migrator(db, settings, findMigrationFiles(app.code))
    const rolledBack = await runningMigrations(log, 'Rolling back migrations.', (report) =>
      migrator.rollback(
        {
          ...(options.steps === undefined ? {} : { steps: options.steps }),
          onMissingFile: (name) => log(line(name, 'Migration file not found')),
        },
        report,
      ),
    )
    if (rolledBack.length === 0) log('\n  Nothing to roll back.\n')
    else databaseChanged(app.folder)
    return 0
  })
}

/** `marg migrate:fresh`: drops every table, then runs every migration. */
export async function migrateFresh(options: DatabaseCommandOptions): Promise<number> {
  const { log, app } = await prepare(options, 'migrate:fresh')
  if (!(await confirmInProduction(app, options))) return 1
  return withDatabase(app, options, { offerToCreate: true }, async (db, settings) => {
    const { Migrator, findMigrationFiles } = await import('../db/migrator.js')
    const migrator = new Migrator(db, settings, findMigrationFiles(app.code))
    const started = performance.now()
    const dropped = await migrator.dropAllTables()
    log('\n  Dropping all tables.\n')
    log(line(`${dropped.length} table(s)`, `${milliseconds(performance.now() - started)} DONE`))
    await runningMigrations(log, 'Running migrations.', (report) => migrator.migrate(report))
    databaseChanged(app.folder)
    return 0
  })
}

/** `marg db:types`: reads the database and writes `database/types.ts`. */
export async function databaseTypes(options: DatabaseCommandOptions): Promise<number> {
  const { log, app } = await prepare(options, 'db:types')
  return withDatabase(app, options, { offerToCreate: false }, async (db, settings) => {
    const { generateTypes, typesFile } = await import('../db/types-file.js')
    const text = await generateTypes(db, settings.driver)
    const file = join(app.folder, typesFile)
    if (existsSync(file) && readFileSync(file, 'utf8') === text) {
      log(`${typesFile} is up to date.`)
      return 0
    }
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    log(`Wrote ${typesFile} from the ${settings.driver} database.`)
    return 0
  })
}

export interface MakeMigrationOptions {
  readonly appFolder: string
  /** Like `create_posts_table` (snake_case; `CreatePostsTable` works too). */
  readonly name: string
  /** `--create=posts`: a migration that creates this table. */
  readonly create?: string
  /** `--table=posts`: a migration that changes this table. */
  readonly table?: string
  /** The time in the file name. Default: now. */
  readonly now?: Date
  readonly log?: (line: string) => void
}

/**
 * `marg make:migration create_posts_table`: writes
 * `database/migrations/YYYY_MM_DD_HHMMSS_create_posts_table.ts`. Like Laravel, the table is
 * guessed from the name (`create_posts_table`, `add_votes_to_users_table`) unless `--create` or
 * `--table` gives it. Returns the file path.
 */
export function makeMigration(options: MakeMigrationOptions): string {
  const log = options.log ?? console.log
  if (!existsSync(join(options.appFolder, 'bootstrap', 'app.ts'))) {
    throw new Error('Run `marg make:migration` inside a Marg app (a folder with bootstrap/app.ts).')
  }
  const name = snakeCase(options.name)
  if (!/^[a-z][a-z0-9_]*$/.test(name)) {
    throw new Error(
      `'${options.name}' cannot be a migration name. Use words in snake_case, like create_posts_table.`,
    )
  }
  const folder = join(options.appFolder, 'database', 'migrations')
  mkdirSync(folder, { recursive: true })
  const existing = migrationNames(folder).find(
    (file) => file.replace(/^\d{4}_\d{2}_\d{2}_\d{6}_/, '') === name,
  )
  if (existing !== undefined) {
    throw new Error(`A migration named ${name} already exists: database/migrations/${existing}.ts`)
  }

  let create = options.create
  let table = options.table
  if (create === undefined && table === undefined) {
    const guessed = guessTable(name)
    create = guessed?.create ? guessed.table : undefined
    table = guessed?.create === false ? guessed.table : undefined
  }
  const text =
    create !== undefined ? createStub(create) : table !== undefined ? tableStub(table) : blankStub()

  const file = join(folder, `${timestamp(options.now ?? new Date())}_${name}.ts`)
  writeFileSync(file, text)
  log(`Created the migration ${relative(options.appFolder, file)}`)
  return file
}

// ----- Shared steps -----

async function prepare(options: DatabaseCommandOptions, command: string) {
  const log = options.log ?? console.log
  const app = await loadCommandApp(options.appFolder, command)
  return { log, app }
}

/**
 * Connects to the app's database and runs `work`. When the database is missing and
 * `offerToCreate` is set, asks to create it first (yes by default, like Laravel).
 */
async function withDatabase(
  app: CommandApp,
  options: DatabaseCommandOptions,
  { offerToCreate }: { offerToCreate: boolean },
  work: (db: AnyKysely, settings: ConnectionSettings) => Promise<number>,
): Promise<number> {
  const log = options.log ?? console.log
  const { readConnectionSettings } = await import('../db/settings.js')
  const { openDatabase, checkConnection, createDatabase } = await import('../db/connect.js')
  const { MissingDatabaseError } = await import('../db/errors.js')
  const settings = readConnectionSettings(
    (app.config as { database?: unknown }).database,
    app.folder,
  )

  const open = async () => {
    const db = await openDatabase(settings, app.folder)
    try {
      await checkConnection(db)
    } catch (error) {
      await db.destroy()
      throw error
    }
    return db
  }

  let db: AnyKysely
  try {
    db = await open()
  } catch (error) {
    if (!(error instanceof MissingDatabaseError) || !offerToCreate) throw error
    const create =
      options.force === true ||
      (await ask(options, log, `${error.what} does not exist. Create it?`, true))
    if (!create) {
      log('Cancelled: the database was not created.')
      return 1
    }
    await createDatabase(settings, app.folder)
    log(`Created: ${error.what.replace(/^The /, 'the ')}.`)
    db = await open()
  }
  try {
    return await work(db, settings)
  } finally {
    await db.destroy()
  }
}

/** In production (`APP_ENV=production`), commands that change the database ask first. */
async function confirmInProduction(app: CommandApp, options: DatabaseCommandOptions) {
  if (options.force === true || app.config.app.env !== 'production') return true
  const log = options.log ?? console.log
  const yes = await ask(
    options,
    log,
    'The app is in production (APP_ENV=production). Do you really want to run this command?',
    false,
  )
  if (!yes) log('Cancelled. Add --force to run it without the question.')
  return yes
}

async function ask(
  options: DatabaseCommandOptions,
  log: (line: string) => void,
  question: string,
  defaultAnswer: boolean,
) {
  if (options.confirm !== undefined) return options.confirm(question, defaultAnswer)
  const hint = defaultAnswer ? 'yes' : 'no'
  if (!process.stdin.isTTY) {
    log(`${question} (yes/no) [${hint}]: ${hint} (not a terminal: the default answer)`)
    return defaultAnswer
  }
  const readline = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const answer = (await readline.question(`${question} (yes/no) [${hint}]: `))
      .trim()
      .toLowerCase()
    if (answer === '') return defaultAnswer
    return answer === 'y' || answer === 'yes'
  } finally {
    readline.close()
  }
}

/** Runs migrations (or rollbacks) and prints one line per migration, like `artisan migrate`. */
async function runningMigrations(
  log: (line: string) => void,
  title: string,
  run: (report: (name: string, time: number) => void) => Promise<string[]>,
) {
  let titled = false
  const names = await run((name, time) => {
    if (!titled) log(`\n  ${title}\n`)
    titled = true
    log(line(name, `${milliseconds(time)} DONE`))
  })
  if (titled) log('')
  return names
}

// ----- Output -----

const lineWidth = 80

/** `  name ........ status`, like Laravel's two-column lines. */
function line(name: string, status: string) {
  const dots = Math.max(3, lineWidth - 4 - name.length - status.length)
  return `  ${name} ${'.'.repeat(dots)} ${status}`
}

function milliseconds(time: number) {
  return `${time < 10 ? time.toFixed(2) : Math.round(time)}ms`
}

// ----- make:migration -----

function snakeCase(name: string) {
  return name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[\s-]+/g, '_')
    .toLowerCase()
}

function migrationNames(folder: string) {
  return readdirSync(folder)
    .filter((file) => file.endsWith('.ts'))
    .map((file) => file.slice(0, -'.ts'.length))
}

/** Laravel's TableGuesser: `create_posts_table` creates `posts`; `add_x_to_posts_table` changes it. */
export function guessTable(name: string): { table: string; create: boolean } | undefined {
  for (const pattern of [/^create_(\w+)_table$/, /^create_(\w+)$/]) {
    const match = pattern.exec(name)
    if (match?.[1] !== undefined) return { table: match[1], create: true }
  }
  for (const pattern of [/_(?:to|from|in)_(\w+)_table$/, /_(?:to|from|in)_(\w+)$/]) {
    const match = pattern.exec(name)
    if (match?.[1] !== undefined) return { table: match[1], create: false }
  }
  return undefined
}

function timestamp(date: Date) {
  const two = (value: number) => String(value).padStart(2, '0')
  return (
    `${date.getFullYear()}_${two(date.getMonth() + 1)}_${two(date.getDate())}_` +
    `${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`
  )
}

function createStub(table: string) {
  return `import { migration } from 'marg/db'

export default migration({
  up: (schema) =>
    schema.create('${table}', (table) => {
      table.id()
      table.timestamps()
    }),

  down: (schema) => schema.dropIfExists('${table}'),
})
`
}

function tableStub(table: string) {
  return `import { migration } from 'marg/db'

export default migration({
  up: (schema) =>
    schema.table('${table}', (table) => {
      //
    }),

  down: (schema) =>
    schema.table('${table}', (table) => {
      //
    }),
})
`
}

function blankStub() {
  return `import { migration } from 'marg/db'

export default migration({
  up: async (schema) => {
    //
  },

  down: async (schema) => {
    //
  },
})
`
}
