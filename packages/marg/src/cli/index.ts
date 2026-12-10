/** marg/cli: The marg command: new, dev, serve, build, start, make:*, migrate, db:*. */
import { build } from './build.js'
import { margVersion } from './marg-package.js'
import {
  createNewApp,
  type NewAppAuth,
  type NewAppDatabase,
  type NewAppFrontend,
  newAppAuths,
  newAppDatabases,
  newAppFrontends,
} from './new-app.js'
import { serve } from './serve.js'

const help = `Marg ${margVersion()}

Usage:
  marg new <name> [--git] [--no-install] [--database=sqlite] [--auth=api] [--frontend=react]
                                           create a new app in the folder <name>
  marg dev                                 run the app and its frontend (Vite) on one URL,
                                           with hot reload; restart the app on changes
  marg serve                               run the app (backend only), restart on changes
  marg build                               build for production: dist/ (and public/build/)
  marg start                               run the built app (production)
  marg key:generate [--show] [--force]     set a new APP_KEY in .env (it signs cookies)
  marg test [<filter>] [--watch] [...]     run the tests in tests/ (Vitest; other options go to it)

Database:
  marg make:migration <name> [--create=<table>] [--table=<table>]
                                           create a migration in database/migrations
  marg migrate [--seed] [--force]          run the migrations that have not run yet
  marg migrate:status                      show which migrations ran
  marg migrate:rollback [--step=<n>] [--force]
                                           undo the last batch (or the last <n> migrations)
  marg migrate:fresh [--seed] [--force]    drop every table, then run every migration
  marg db:types [--check] [--from-database]
                                           write database/types.ts from the migrations
  marg db:seed [<name>] [--force]          run database/seeders/DatabaseSeeder (or <name>)
  marg make:seeder <name>                  create a seeder in database/seeders
  marg make:factory <name>                 create a factory in database/factories

Auth:
  marg auth:prune-tokens [--hours=24]      delete API tokens that expired more than <hours> ago

Cache:
  marg cache:clear [<store>]               remove every cache item and lock (default: CACHE_STORE)
  marg cache:prune [<store>]               delete expired cache items and locks (database store)

Options for new:
  --git                  create a git repo with a first commit
  --no-install           do not install the packages
  --database=<driver>    sqlite (default), pgsql, mysql or mariadb
  --auth=<kit>           api (default): register, login, logout, /api/user and API tokens,
                         as code in the app; none: only the core (build your own)
  --frontend=<kit>       react (default): React + TypeScript + Vite + Tailwind in resources/;
                         none: no frontend (an API only). Vue, Svelte and Inertia: later

--seed: run the seeders after the migrations (database/seeders/DatabaseSeeder).
--check (db:types): write nothing; fail when database/types.ts does not match the migrations.
--from-database (db:types): read a live database instead (for migrations that run raw SQL).
--force: no questions (runs in production, creates a missing database).`

/** Runs the `marg` command with the given arguments. Returns the exit code. */
export async function main(args: readonly string[]): Promise<number> {
  const [command, ...rest] = args
  const flags = rest.filter((arg) => arg.startsWith('--'))
  const values = rest.filter((arg) => !arg.startsWith('--'))
  const option = (name: string) =>
    flags.find((flag) => flag.startsWith(`--${name}=`))?.slice(name.length + 3)
  const unknownFlags = (...known: string[]) =>
    flags.filter((flag) => !known.includes(flag.replace(/=.*$/, '')))

  try {
    switch (command) {
      case 'new': {
        const [name] = values
        const unknown = unknownFlags('--git', '--no-install', '--database', '--auth', '--frontend')
        const database = option('database') ?? 'sqlite'
        if (!newAppDatabases.includes(database as NewAppDatabase)) {
          console.error(`--database must be one of: ${newAppDatabases.join(', ')}\n`)
          return 1
        }
        const auth = option('auth') ?? 'api'
        if (!newAppAuths.includes(auth as NewAppAuth)) {
          console.error(`--auth must be one of: ${newAppAuths.join(', ')}\n`)
          return 1
        }
        const frontend = option('frontend') ?? 'react'
        if (!newAppFrontends.includes(frontend as NewAppFrontend)) {
          console.error(`--frontend must be one of: ${newAppFrontends.join(', ')}\n`)
          return 1
        }
        if (name === undefined || unknown.length > 0) return usageError(unknown)
        createNewApp({
          name,
          parentFolder: process.cwd(),
          git: flags.includes('--git'),
          install: !flags.includes('--no-install'),
          database: database as NewAppDatabase,
          auth: auth as NewAppAuth,
          frontend: frontend as NewAppFrontend,
        })
        return 0
      }
      case 'test': {
        const { runTests } = await import('./test.js')
        return runTests(process.cwd(), rest)
      }
      case 'key:generate': {
        const unknown = unknownFlags('--show', '--force')
        if (values.length > 0 || unknown.length > 0) return usageError([...values, ...unknown])
        const { keyGenerate } = await import('./key.js')
        return keyGenerate({
          appFolder: process.cwd(),
          show: flags.includes('--show'),
          force: flags.includes('--force'),
        })
      }
      case 'auth:prune-tokens': {
        const unknown = unknownFlags('--hours')
        if (values.length > 0 || unknown.length > 0) return usageError([...values, ...unknown])
        const hours = option('hours')
        if (hours !== undefined && !/^\d+$/.test(hours)) {
          console.error('--hours must be a whole number, like --hours=24')
          return 1
        }
        const { useTypeScriptSource } = await import('./app-source.js')
        useTypeScriptSource()
        const { pruneTokens } = await import('./database.js')
        return await pruneTokens({
          appFolder: process.cwd(),
          ...(hours === undefined ? {} : { hours: Number(hours) }),
        })
      }
      case 'cache:clear':
      case 'cache:prune': {
        if (values.length > 1 || flags.length > 0) return usageError([...values.slice(1), ...flags])
        const { useTypeScriptSource } = await import('./app-source.js')
        useTypeScriptSource()
        const { cacheCommand } = await import('./database.js')
        const [store] = values
        return await cacheCommand({
          appFolder: process.cwd(),
          action: command === 'cache:clear' ? 'clear' : 'prune',
          ...(store === undefined ? {} : { store }),
        })
      }
      case 'dev':
      case 'serve':
      case 'build':
      case 'start': {
        if (rest.length > 0) return usageError(rest)
        if (command === 'serve') await serve(process.cwd())
        if (command === 'build') await build(process.cwd())
        if (command === 'dev') {
          const { dev } = await import('./dev.js')
          await dev(process.cwd())
        }
        if (command === 'start') {
          const { startBuiltApp } = await import('./start.js')
          return await startBuiltApp(process.cwd())
        }
        return 0
      }
      case 'make:migration': {
        const [name] = values
        const unknown = unknownFlags('--create', '--table')
        if (name === undefined || unknown.length > 0) return usageError(unknown)
        const { makeMigration } = await import('./database.js')
        const create = option('create')
        const table = option('table')
        makeMigration({
          appFolder: process.cwd(),
          name,
          ...(create === undefined ? {} : { create }),
          ...(table === undefined ? {} : { table }),
        })
        return 0
      }
      case 'make:seeder':
      case 'make:factory': {
        const [name] = values
        if (name === undefined || values.length > 1 || flags.length > 0) {
          return usageError([...values.slice(1), ...flags])
        }
        const { makeSeeder, makeFactory } = await import('./database.js')
        const make = command === 'make:seeder' ? makeSeeder : makeFactory
        make({ appFolder: process.cwd(), name })
        return 0
      }
      case 'migrate':
      case 'migrate:status':
      case 'migrate:rollback':
      case 'migrate:fresh':
      case 'db:types':
      case 'db:seed': {
        const unknown = unknownFlags(
          '--force',
          ...(command === 'migrate:rollback' ? ['--step'] : []),
          ...(command === 'migrate' || command === 'migrate:fresh' ? ['--seed'] : []),
          ...(command === 'db:types' ? ['--check', '--from-database'] : []),
        )
        const allowedValues = command === 'db:seed' ? 1 : 0
        if (values.length > allowedValues || unknown.length > 0) {
          return usageError([...values.slice(allowedValues), ...unknown])
        }
        const step = option('step')
        if (step !== undefined && !/^[1-9]\d*$/.test(step)) {
          console.error('--step must be a whole number, like --step=2')
          return 1
        }
        // Commands run the app's TypeScript source directly (migrations, config).
        const { useTypeScriptSource } = await import('./app-source.js')
        useTypeScriptSource()
        const commands = await import('./database.js')
        const options = { appFolder: process.cwd(), force: flags.includes('--force') }
        const seed = flags.includes('--seed')
        if (command === 'migrate') return await commands.migrate({ ...options, seed })
        if (command === 'migrate:status') return await commands.migrateStatus(options)
        if (command === 'migrate:fresh') return await commands.migrateFresh({ ...options, seed })
        if (command === 'db:types') {
          if (flags.includes('--check') && flags.includes('--from-database')) {
            console.error('Use --check or --from-database, not both.')
            return 1
          }
          return await commands.databaseTypes({
            ...options,
            check: flags.includes('--check'),
            fromDatabase: flags.includes('--from-database'),
          })
        }
        if (command === 'db:seed') {
          const [name] = values
          return await commands.databaseSeed({
            ...options,
            ...(name === undefined ? {} : { name }),
          })
        }
        return await commands.migrateRollback({
          ...options,
          ...(step === undefined ? {} : { steps: Number(step) }),
        })
      }
      case '--version':
      case '-v':
        console.log(margVersion())
        return 0
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        console.log(help)
        return 0
      default:
        return usageError([command])
    }
  } catch (error) {
    console.error(`\n${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

function usageError(unknown: readonly string[]) {
  if (unknown.length > 0) console.error(`Unknown: ${unknown.join(' ')}\n`)
  console.error(help)
  return 1
}
