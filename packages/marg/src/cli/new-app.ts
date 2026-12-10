import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { margPackageDirectory, margVersion, runsFromMargRepo } from './marg-package.js'

/** The databases `marg new --database=…` knows. */
export const newAppDatabases = ['sqlite', 'pgsql', 'mysql', 'mariadb'] as const
export type NewAppDatabase = (typeof newAppDatabases)[number]

export interface NewAppOptions {
  /** The app name, also its folder name, for example `my-app`. */
  readonly name: string
  /** The folder to create the app in. */
  readonly parentFolder: string
  /** Create a git repo with a first commit. */
  readonly git: boolean
  /** Install the packages (with pnpm when it is there, else npm). */
  readonly install: boolean
  /** The database the app uses (`DB_CONNECTION` in `.env`). Default: `sqlite`. */
  readonly database?: NewAppDatabase
  /** Where to print progress. */
  readonly log?: (line: string) => void
}

/**
 * Creates a new app from the starter that ships inside this `marg` package.
 * Returns the app folder.
 */
export function createNewApp(options: NewAppOptions) {
  const log = options.log ?? console.log
  const name = basename(options.name)
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(name)) {
    throw new Error(
      `'${name}' cannot be an app name. Use lowercase letters, numbers, '-', '_' and '.', like 'my-app'.`,
    )
  }
  const appFolder = resolve(options.parentFolder, options.name)
  if (existsSync(appFolder) && readdirSync(appFolder).length > 0) {
    throw new Error(`The folder ${appFolder} already exists and is not empty.`)
  }

  const packageManager = findPackageManager()
  const starter = starterFolder()
  cpSync(starter, appFolder, {
    recursive: true,
    filter: (file) => !['node_modules', 'dist', '.env'].includes(relative(starter, file)),
  })
  // npm leaves .gitignore files out of published packages, so the shipped starter calls it `gitignore`.
  if (existsSync(join(appFolder, 'gitignore'))) {
    renameSync(join(appFolder, 'gitignore'), join(appFolder, '.gitignore'))
  }
  const database = options.database ?? 'sqlite'
  for (const file of ['.env.example', '.env']) {
    const example = readFileSync(join(appFolder, '.env.example'), 'utf8')
    writeFileSync(join(appFolder, file), useDatabase(example, database, name))
  }
  writeAppPackageJson(appFolder, name, margDependency(packageManager, log))
  log(`Created ${name} in ${appFolder}`)

  if (options.install) {
    log(`Installing packages with ${packageManager}…`)
    run(packageManager, ['install'], appFolder)
    // Like `laravel new`: with SQLite, the database is ready at once (it needs no server).
    if (database === 'sqlite') {
      const migrated = spawnSync(
        process.execPath,
        [join(margPackageDirectory, 'dist', 'cli', 'bin.js'), 'migrate', '--force'],
        { cwd: appFolder, stdio: 'inherit' },
      )
      if (migrated.status !== 0) log('The first `marg migrate` failed. Run it again in the app.')
    }
  }
  if (options.git) createGitRepo(appFolder, log)

  const folderToEnter = relative(options.parentFolder, appFolder) || '.'
  log(`\nDone. Next:\n  cd ${folderToEnter}\n  marg serve`)
  return appFolder
}

/**
 * Sets `DB_CONNECTION` in the `.env` text. For a database server, the `DB_*` lines are switched on
 * with the driver's port and the app name as the database name (like the Laravel installer).
 */
export function useDatabase(envText: string, database: NewAppDatabase, appName: string) {
  let text = envText.replace(/^DB_CONNECTION=.*$/m, `DB_CONNECTION=${database}`)
  if (database === 'sqlite') return text
  text = text.replace(/^# (DB_(HOST|PORT|DATABASE|USERNAME|PASSWORD)=)/gm, '$1')
  text = text.replace(/^DB_PORT=.*$/m, `DB_PORT=${database === 'pgsql' ? 5432 : 3306}`)
  return text.replace(/^DB_DATABASE=.*$/m, `DB_DATABASE=${appName.replace(/[-.]/g, '_')}`)
}

/**
 * The starter folder. In the Marg repo it is the repo's `starter/` (so changes show up at once);
 * in an installed package it is the copy shipped inside the package.
 */
function starterFolder() {
  const folder = runsFromMargRepo()
    ? resolve(margPackageDirectory, '..', '..', 'starter')
    : join(margPackageDirectory, 'starter')
  if (!existsSync(join(folder, 'package.json'))) {
    throw new Error(`The app starter is missing at ${folder}. The marg package seems broken.`)
  }
  return folder
}

/**
 * The version of `marg` the new app depends on: the running version, or, when marg runs from the
 * Marg repo, a link to the local package (so the app uses the code you are working on).
 */
function margDependency(packageManager: PackageManager, log: (line: string) => void) {
  if (!runsFromMargRepo()) return margVersion()
  const protocol = packageManager === 'pnpm' ? 'link' : 'file'
  log(`Marg runs from a repo checkout: the app will use the local marg at ${margPackageDirectory}`)
  return `${protocol}:${margPackageDirectory}`
}

function writeAppPackageJson(appFolder: string, name: string, margVersion: string) {
  const file = join(appFolder, 'package.json')
  const packageJson: { name: string; dependencies: Record<string, string> } = JSON.parse(
    readFileSync(file, 'utf8'),
  )
  packageJson.name = name
  packageJson.dependencies.marg = margVersion
  writeFileSync(file, `${JSON.stringify(packageJson, null, 2)}\n`)
}

type PackageManager = 'pnpm' | 'npm'

function findPackageManager(): PackageManager {
  const pnpm = spawnSync('pnpm', ['--version'], {
    stdio: 'ignore',
    shell: process.platform === 'win32',
  })
  return pnpm.status === 0 ? 'pnpm' : 'npm'
}

function createGitRepo(appFolder: string, log: (line: string) => void) {
  run('git', ['init', '--quiet'], appFolder)
  run('git', ['add', '--all'], appFolder)
  const commit = spawnSync('git', ['commit', '--quiet', '--message', 'Create a new Marg app'], {
    cwd: appFolder,
    stdio: 'inherit',
  })
  log(commit.status === 0 ? 'Created a git repo.' : 'Created a git repo (the first commit failed).')
}

function run(command: string, args: string[], cwd: string) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  if (result.status !== 0) {
    throw new Error(`\`${command} ${args.join(' ')}\` failed in ${cwd}.`)
  }
}
