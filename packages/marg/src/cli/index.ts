/** marg/cli: The marg command: new, dev, serve, build, start, make:*, migrate, db:*, and yours. */
import { build } from './build.js'
import { builtInCommands, builtInHelp, builtInNames, listText } from './commands.js'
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

/** `make:model`'s one-letter flags (they combine: `-mfsc`). */
const modelShortFlags: Readonly<Record<string, string>> = {
  m: '--migration',
  f: '--factory',
  s: '--seed',
  c: '--controller',
  p: '--policy',
  R: '--requests',
  a: '--all',
}

/** Runs the `marg` command with the given arguments. Returns the exit code. */
export async function main(args: readonly string[]): Promise<number> {
  const [command, ...given] = args
  // `make:model Post -mfsc` is `make:model Post --migration --factory --seed --controller`.
  const rest =
    command === 'make:model'
      ? given.flatMap((arg) =>
          /^-[a-zA-Z]+$/.test(arg)
            ? [...arg.slice(1)].map((letter) => modelShortFlags[letter] ?? `-${letter}`)
            : [arg],
        )
      : given
  const flags = rest.filter((arg) => arg.startsWith('-'))
  const values = rest.filter((arg) => !arg.startsWith('-'))
  const option = (name: string) =>
    flags.find((flag) => flag.startsWith(`--${name}=`))?.slice(name.length + 3)
  const unknownFlags = (...known: string[]) =>
    flags.filter((flag) => !known.includes(flag.replace(/=.*$/, '')))

  // `marg make:model --help` (not `marg test --help`: Vitest's options are the useful ones there).
  const builtIn = builtInCommands.find((known) => known.name === command)
  if (
    builtIn !== undefined &&
    command !== 'test' &&
    (flags.includes('--help') || flags.includes('-h'))
  ) {
    console.log(builtInHelp(builtIn))
    return 0
  }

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
        if (name === undefined || unknown.length > 0) return usageError(unknown, command)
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
        if (values.length > 0 || unknown.length > 0)
          return usageError([...values, ...unknown], command)
        const { keyGenerate } = await import('./key.js')
        return keyGenerate({
          appFolder: process.cwd(),
          show: flags.includes('--show'),
          force: flags.includes('--force'),
        })
      }
      case 'auth:prune-tokens': {
        const unknown = unknownFlags('--hours')
        if (values.length > 0 || unknown.length > 0)
          return usageError([...values, ...unknown], command)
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
        if (values.length > 1 || flags.length > 0)
          return usageError([...values.slice(1), ...flags], command)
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
        if (rest.length > 0) return usageError(rest, command)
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
        const unknown = unknownFlags('--create', '--table', '--force')
        if (name === undefined || unknown.length > 0) return usageError(unknown, command)
        const { makeMigration } = await import('./make.js')
        const create = option('create')
        const table = option('table')
        makeMigration({
          appFolder: process.cwd(),
          name,
          force: flags.includes('--force'),
          ...(create === undefined ? {} : { create }),
          ...(table === undefined ? {} : { table }),
        })
        return 0
      }
      case 'make:seeder':
      case 'make:factory': {
        const [name] = values
        const unknown = unknownFlags('--force')
        if (name === undefined || values.length > 1 || unknown.length > 0) {
          return usageError([...values.slice(1), ...unknown], command)
        }
        const { makeSeeder, makeFactory } = await import('./make.js')
        const make = command === 'make:seeder' ? makeSeeder : makeFactory
        make({ appFolder: process.cwd(), name, force: flags.includes('--force') })
        return 0
      }
      case 'make:model': {
        const [name] = values
        const unknown = unknownFlags(
          ...Object.values(modelShortFlags),
          '--api',
          '--parent',
          '--force',
        )
        if (name === undefined || values.length > 1 || unknown.length > 0) {
          return usageError([...values.slice(1), ...unknown], command)
        }
        const all = flags.includes('--all')
        const flag = (name: string) => all || flags.includes(name)
        const { makeModel } = await import('./make.js')
        const migration = flag('--migration')
        const parentOption = option('parent')
        makeModel({
          appFolder: process.cwd(),
          name,
          migration,
          factory: flag('--factory'),
          seed: flag('--seed'),
          controller: flag('--controller'),
          policy: flag('--policy'),
          requests: flag('--requests'),
          api: flag('--api'),
          ...(parentOption === undefined ? {} : { parent: parentOption }),
          force: flags.includes('--force'),
        })
        // The new table is in database/types.ts at once, so `Model<'posts'>` type-checks.
        if (migration) await writeDatabaseTypes()
        return 0
      }
      case 'make:controller':
      case 'make:request':
      case 'make:middleware':
      case 'make:policy':
      case 'make:test':
      case 'make:command': {
        const [name] = values
        const allowed = {
          'make:controller': ['--api', '--resource', '--model', '--parent'],
          'make:request': [],
          'make:middleware': [],
          'make:policy': ['--model'],
          'make:test': ['--unit'],
          'make:command': ['--command'],
        }[command]
        const unknown = unknownFlags('--force', ...allowed)
        if (name === undefined || values.length > 1 || unknown.length > 0) {
          return usageError([...values.slice(1), ...unknown], command)
        }
        const make = await import('./make.js')
        const options = { appFolder: process.cwd(), name, force: flags.includes('--force') }
        const model = option('model')
        const withModel = model === undefined ? {} : { model }
        if (command === 'make:controller') {
          make.makeController({
            ...options,
            api: flags.includes('--api'),
            resource: flags.includes('--resource'),
            ...withModel,
            ...(option('parent') === undefined ? {} : { parent: option('parent') as string }),
          })
        }
        if (command === 'make:request') make.makeRequest(options)
        if (command === 'make:middleware') make.makeMiddleware(options)
        if (command === 'make:policy') make.makePolicy({ ...options, ...withModel })
        if (command === 'make:test') make.makeTest({ ...options, unit: flags.includes('--unit') })
        if (command === 'make:command') {
          const name = option('command')
          make.makeCommand({ ...options, ...(name === undefined ? {} : { command: name }) })
        }
        return 0
      }
      case 'stub:publish': {
        const unknown = unknownFlags('--force')
        if (values.length > 0 || unknown.length > 0) {
          return usageError([...values, ...unknown], command)
        }
        const { publishStubs } = await import('./stubs.js')
        return publishStubs({ appFolder: process.cwd(), force: flags.includes('--force') })
      }
      case 'route:list': {
        const unknown = unknownFlags('--path', '--method', '--json')
        if (values.length > 0 || unknown.length > 0) {
          return usageError([...values, ...unknown], command)
        }
        const { routeList } = await import('./route-list.js')
        const path = option('path')
        const method = option('method')
        return await routeList({
          appFolder: process.cwd(),
          json: flags.includes('--json'),
          ...(path === undefined ? {} : { path }),
          ...(method === undefined ? {} : { method }),
        })
      }
      case 'route:types': {
        const unknown = unknownFlags('--check')
        if (values.length > 0 || unknown.length > 0) {
          return usageError([...values, ...unknown], command)
        }
        const { routeTypes } = await import('./route-types.js')
        return await routeTypes({ appFolder: process.cwd(), check: flags.includes('--check') })
      }
      case 'list': {
        if (rest.length > 0) return usageError(rest, command)
        const { listAppCommands } = await import('./app-commands.js')
        const appCommands = await listAppCommands(process.cwd(), builtInNames)
        console.log(
          listText(
            margVersion(),
            appCommands.map(({ definition }) => definition),
          ),
        )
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
          return usageError([...values.slice(allowedValues), ...unknown], command)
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
      case '-h': {
        // `marg help make:model` is `marg make:model --help`.
        const [name] = values
        const known = builtInCommands.find((builtIn) => builtIn.name === name)
        if (known !== undefined) {
          console.log(builtInHelp(known))
          return 0
        }
        if (name !== undefined) return main([name, '--help'])
        console.log(listText(margVersion(), []))
        console.log('\nYour own commands (src/console/): marg list')
        return 0
      }
      default: {
        if (command.startsWith('-')) return usageError([command])
        // The app's own commands (src/console/).
        const { runAppCommand } = await import('./app-commands.js')
        const code = await runAppCommand(process.cwd(), command, given, builtInNames)
        if (code !== undefined) return code
        console.error(`There is no command '${command}'. Run \`marg list\` to see every command.`)
        return 1
      }
    }
  } catch (error) {
    console.error(`\n${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

function usageError(unknown: readonly string[], command?: string) {
  if (unknown.length > 0) console.error(`Unknown: ${unknown.join(' ')}\n`)
  const builtIn = builtInCommands.find((known) => known.name === command)
  console.error(builtIn === undefined ? listText(margVersion(), []) : builtInHelp(builtIn))
  return 1
}

/** `marg db:types`, after `make:model -m` (only apps with a database). */
async function writeDatabaseTypes() {
  const { existsSync } = await import('node:fs')
  const { join } = await import('node:path')
  if (!existsSync(join(process.cwd(), 'config', 'database.ts'))) return
  const { useTypeScriptSource } = await import('./app-source.js')
  useTypeScriptSource()
  const { databaseTypes } = await import('./database.js')
  await databaseTypes({ appFolder: process.cwd() })
}
