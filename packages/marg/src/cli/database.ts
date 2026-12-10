/**
 * The database commands: `make:migration`, `migrate`, `migrate:status`, `migrate:rollback`,
 * `migrate:fresh`, `db:types`, `db:seed`, `make:seeder` and `make:factory`. They work like
 * Laravel's `artisan` commands.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { pathToFileURL } from 'node:url'
import type { CacheStoreName } from '../cache/repository.js'
import type { DatabaseManager } from '../db/manager.js'
import type { AnyKysely } from '../db/schema.js'
import type { ConnectionSettings } from '../db/settings.js'
import { tableForClass } from '../orm/naming.js'
import { type CommandApp, loadCommandApp } from './app-source.js'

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

/** `--seed`: run the seeders after the migrations. */
export interface SeedOption {
  readonly seed?: boolean
}

/** `marg migrate`: runs the migrations that have not run yet. Returns the exit code. */
export async function migrate(options: DatabaseCommandOptions & SeedOption): Promise<number> {
  const { log, app } = await prepare(options, 'migrate')
  if (!(await confirmInProduction(app, options))) return 1
  return withDatabase(app, options, { offerToCreate: true }, async (db, settings) => {
    const { Migrator, findMigrationFiles } = await import('../db/migrator.js')
    const migrator = new Migrator(db, settings, findMigrationFiles(app.code))
    const ran = await runningMigrations(log, 'Running migrations.', (report) =>
      migrator.migrate(report),
    )
    if (ran.length === 0) log('\n  Nothing to migrate.\n')
    if (options.seed === true) return seed(app, log, undefined)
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
    return 0
  })
}

/** `marg migrate:fresh`: drops every table, then runs every migration (`--seed`: then seeds). */
export async function migrateFresh(options: DatabaseCommandOptions & SeedOption): Promise<number> {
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
    if (options.seed === true) return seed(app, log, undefined)
    return 0
  })
}

/**
 * `marg db:seed [name]`: runs `database/seeders/DatabaseSeeder` (or the seeder named), in one
 * transaction: if a seeder fails, nothing it wrote stays.
 */
export async function databaseSeed(
  options: DatabaseCommandOptions & { readonly name?: string },
): Promise<number> {
  const { log, app } = await prepare(options, 'db:seed')
  if (!(await confirmInProduction(app, options))) return 1
  return withDatabase(app, options, { offerToCreate: false }, () => seed(app, log, options.name))
}

export interface DatabaseTypesOptions extends DatabaseCommandOptions {
  /** `--from-database`: read a live database instead of the migrations. */
  readonly fromDatabase?: boolean
  /** `--check`: write nothing; fail when `database/types.ts` does not match the migrations. */
  readonly check?: boolean
}

/**
 * `marg db:types`: replays the migrations in memory (no database needed) and writes
 * `database/types.ts`. `--from-database` reads a live database instead; `--check` only compares.
 */
export async function databaseTypes(options: DatabaseTypesOptions): Promise<number> {
  const { log, app } = await prepare(options, 'db:types')
  const { typesFile } = await import('../db/types-file.js')
  const file = join(app.folder, typesFile)
  const write = (text: string, from: string) => {
    if (existsSync(file) && readFileSync(file, 'utf8') === text) {
      log(`${typesFile} is up to date.`)
      return 0
    }
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    log(`Wrote ${typesFile} from ${from}.`)
    return 0
  }

  if (options.fromDatabase === true) {
    return withDatabase(app, options, { offerToCreate: false }, async (db, settings) => {
      const { generateTypes } = await import('../db/types-file.js')
      return write(await generateTypes(db, settings.driver), `the ${settings.driver} database`)
    })
  }
  if (options.check === true) {
    const problem = await typesProblem(app, log)
    if (problem === undefined) return 0
    log(problem)
    return 1
  }
  const { text } = await typesFromMigrations(app, log)
  return write(text, 'the migrations')
}

/**
 * `marg db:types --check` and `marg build`: `undefined` when `database/types.ts` matches the
 * migrations, else a short message that says what differs and what to run. A file read from a
 * database (`--from-database`) is not compared: the migrations can't say what it should be.
 */
export async function typesProblem(
  app: CommandApp,
  log: (line: string) => void,
): Promise<string | undefined> {
  const { isFromDatabase, typesDifferences, typesFile } = await import('../db/types-file.js')
  const file = join(app.folder, typesFile)
  const { tables, text } = await typesFromMigrations(app, log)
  if (!existsSync(file)) {
    return `${typesFile} does not exist. Run \`marg db:types\`, then commit it.`
  }
  const existing = readFileSync(file, 'utf8')
  if (isFromDatabase(existing)) {
    log(
      `${typesFile} was read from a database (\`marg db:types --from-database\`), so it is not ` +
        'checked against the migrations.',
    )
    return undefined
  }
  if (existing === text) {
    log(`${typesFile} matches the migrations.`)
    return undefined
  }
  const differences = typesDifferences(existing, tables)
  return [
    `${typesFile} does not match the migrations:`,
    ...(differences.length > 0
      ? differences.map((difference) => `  ${difference}`)
      : ['  the file differs (edited by hand?)']),
    'Run `marg db:types`, then commit it.',
  ].join('\n')
}

/** Replays the app's migrations and gives the tables and the text of `database/types.ts`. */
async function typesFromMigrations(app: CommandApp, log: (line: string) => void) {
  const { findMigrationFiles } = await import('../db/migrator.js')
  const { replayMigrations } = await import('../db/replay.js')
  const { renderMigrationTypes, typesFromMigrations: typeTables } = await import(
    '../db/types-file.js'
  )
  const { loadedConfigToken } = await import('../core/config.js')
  const { appCodeToken } = await import('../core/app-code.js')
  const replay = await replayMigrations(findMigrationFiles(app.code), {
    bind: (root) => {
      root.bind(loadedConfigToken, app.config)
      root.bind(appCodeToken, app.code)
    },
  })
  for (const warning of replay.warnings) log(`Warning: ${warning}`)
  const tables = typeTables(replay.tables)
  return { tables, text: renderMigrationTypes(tables) }
}

/**
 * `marg build` runs this first: fails with the `--check` message when `database/types.ts` does
 * not match the migrations (like a lock file check). Apps without `config/database.ts` pass.
 */
export async function checkTypesForBuild(appFolder: string, log: (line: string) => void) {
  if (!existsSync(join(appFolder, 'config', 'database.ts'))) return
  const app = await loadCommandApp(appFolder, 'build')
  const problem = await typesProblem(app, log)
  if (problem !== undefined) throw new Error(problem)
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

export interface MakeFileOptions {
  readonly appFolder: string
  /** `PostSeeder`, or for a factory `PostFactory` (or `Post`). */
  readonly name: string
  readonly log?: (line: string) => void
}

/** `marg make:seeder PostSeeder`: writes `database/seeders/PostSeeder.ts`. Returns the file path. */
export function makeSeeder(options: MakeFileOptions): string {
  const name = className(options.name, 'make:seeder', 'PostSeeder')
  return writeNewFile(options, join('database', 'seeders', `${name}.ts`), seederStub())
}

/**
 * `marg make:factory PostFactory`: writes `database/factories/PostFactory.ts` for the model
 * `src/models/Post.ts`. Returns the file path.
 */
export function makeFactory(options: MakeFileOptions): string {
  const name = className(options.name, 'make:factory', 'PostFactory')
  const model = name.replace(/Factory$/, '')
  if (model === '') throw new Error('Give the factory a model name, like PostFactory.')
  const file = join('database', 'factories', `${model}Factory.ts`)
  const text = factoryStub(model, tableForClass(model))
  if (!existsSync(join(options.appFolder, 'src', 'models', `${model}.ts`))) {
    ;(options.log ?? console.log)(
      `Note: there is no model src/models/${model}.ts yet. The factory imports it from there.`,
    )
  }
  return writeNewFile(options, file, text)
}

function className(name: string, command: string, example: string) {
  const trimmed = name.trim()
  if (!/^[A-Z][A-Za-z0-9]*$/.test(trimmed)) {
    throw new Error(`'${name}' cannot be a ${command} name. Use a class name, like ${example}.`)
  }
  return trimmed
}

function writeNewFile(options: MakeFileOptions, file: string, text: string) {
  const log = options.log ?? console.log
  if (!existsSync(join(options.appFolder, 'bootstrap', 'app.ts'))) {
    throw new Error('Run this command inside a Marg app (a folder with bootstrap/app.ts).')
  }
  const path = join(options.appFolder, file)
  if (existsSync(path)) throw new Error(`${file} already exists.`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  log(`Created ${file}`)
  return path
}

function seederStub() {
  return `import { seeder } from 'marg/orm'

export default seeder(async () => {
  //
})
`
}

function factoryStub(model: string, table: string) {
  return `import { factory } from 'marg/orm'
import { ${model} } from '../../src/models/${model}.js'

const ${model}Factory = factory(${model}, (fake) => ({
  //
}))

export default ${model}Factory

// Lets \`${model}.factory()\` know this factory's states.
declare module 'marg/orm' {
  interface ModelFactories {
    ${table}: typeof ${model}Factory
  }
}
`
}

/**
 * `marg auth:prune-tokens [--hours=24]`: deletes API tokens that expired more than `hours` ago
 * (like Sanctum's `sanctum:prune-expired`).
 */
export async function pruneTokens(
  options: DatabaseCommandOptions & { readonly hours?: number },
): Promise<number> {
  const { log, app } = await prepare(options, 'auth:prune-tokens')
  const hours = options.hours ?? 24
  return withDatabase(app, options, { offerToCreate: false }, async () => {
    const { pruneExpiredTokens } = await import('../auth/personal-access-token.js')
    const count = await pruneExpiredTokens(hours)
    log(`Deleted ${count} API token(s) that expired more than ${hours} hours ago.`)
    return 0
  })
}

/**
 * `marg cache:clear [store]` removes every item and lock of the store (default: `CACHE_STORE`);
 * `marg cache:prune [store]` deletes only the expired ones (the database store keeps them until
 * then).
 */
export async function cacheCommand(
  options: DatabaseCommandOptions & { readonly action: 'clear' | 'prune'; readonly store?: string },
): Promise<number> {
  const { log, app } = await prepare(options, `cache:${options.action}`)
  const { CacheManager, cacheStoreNames } = await import('../cache/repository.js')
  const name = options.store ?? app.config.cache.default
  if (!cacheStoreNames.includes(name as CacheStoreName)) {
    log(`There is no cache store '${name}'. Use one of: ${cacheStoreNames.join(', ')}.`)
    return 1
  }
  const run = async (database: DatabaseManager | undefined) => {
    const cache = new CacheManager(app.config.cache, database, app.folder)
    try {
      const store = cache.store(name as CacheStoreName)
      if (options.action === 'clear') {
        await store.flush()
        log(`Cleared the cache (store: ${name}).`)
      } else {
        const count = await store.prune()
        log(`Deleted ${count} expired cache item(s) and lock(s) (store: ${name}).`)
      }
      return 0
    } finally {
      await cache.close()
    }
  }
  if (name !== 'database') return run(undefined)
  return withDatabase(app, options, { offerToCreate: false }, async (db, settings) => {
    const { DatabaseManager } = await import('../db/manager.js')
    return run(DatabaseManager.using(settings, db))
  })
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
  // Migrations and seeders may use models and `DB`: they get this connection.
  const { startFacadeRoot, stopFacadeRoot } = await import('../core/facade.js')
  const { loadedConfigToken } = await import('../core/config.js')
  const { appCodeToken } = await import('../core/app-code.js')
  const { DatabaseManager } = await import('../db/manager.js')
  const { CacheManager } = await import('../cache/repository.js')
  const facades = startFacadeRoot()
  const database = DatabaseManager.using(settings, db)
  const cache = new CacheManager(app.config.cache, database, app.folder)
  facades.bind(loadedConfigToken, app.config)
  facades.bind(appCodeToken, app.code)
  facades.bind(DatabaseManager, database)
  facades.bind(CacheManager, cache)
  try {
    return await work(db, settings)
  } finally {
    stopFacadeRoot(facades)
    await cache.close()
    await db.destroy()
  }
}

/** Runs a seeder (by default `DatabaseSeeder`) in one transaction, printing each seeder. */
async function seed(app: CommandApp, log: (line: string) => void, name: string | undefined) {
  const { DB } = await import('../db/manager.js')
  const { isSeeder, runSeeder } = await import('../orm/seeder.js')
  const folder = join(app.code.directory, 'database', 'seeders')
  const seederName = name ?? 'DatabaseSeeder'
  const files = existsSync(folder)
    ? readdirSync(folder).filter(
        (file) => file.endsWith(app.code.extension) && !file.endsWith(`.d${app.code.extension}`),
      )
    : []
  const file = files.find((candidate) => candidate === `${seederName}${app.code.extension}`)
  if (file === undefined) {
    const known = files.map((candidate) => candidate.slice(0, -app.code.extension.length))
    throw new Error(
      `There is no seeder database/seeders/${seederName}${app.code.extension}.` +
        (known.length > 0 ? ` The seeders are: ${known.join(', ')}.` : '') +
        ` Create one with \`marg make:seeder ${seederName}\`.`,
    )
  }

  // Load every seeder file, so a seeder that calls another one can print its name.
  const names = new Map<unknown, string>()
  let wanted: unknown
  for (const candidate of files) {
    const exports: { default?: unknown } = await import(pathToFileURL(join(folder, candidate)).href)
    const seederOfFile = exports.default
    const fileName = candidate.slice(0, -app.code.extension.length)
    if (!isSeeder(seederOfFile)) {
      if (candidate === file) {
        throw new Error(
          `database/seeders/${candidate} must end with \`export default seeder(async () => { … })\` (from 'marg/orm').`,
        )
      }
      continue
    }
    names.set(seederOfFile, fileName)
    if (candidate === file) wanted = seederOfFile
  }

  log('\n  Seeding the database.\n')
  await DB.transaction(() =>
    runSeeder(wanted as Parameters<typeof runSeeder>[0], {
      nameOf: (seeder) => names.get(seeder) ?? 'Seeder',
      running: (seederName) => log(line(seederName, 'RUNNING')),
      done: (seederName, time) => log(line(seederName, `${milliseconds(time)} DONE`)),
    }),
  )
  log('')
  return 0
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
