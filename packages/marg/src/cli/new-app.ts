import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { generateAppKey } from '../auth/app-key.js'
import { renderRouteTypes, routeTypesFile } from '../core/route-types-text.js'
import { withEnvValue } from './key.js'
import { margPackageDirectory, margVersion, runsFromMargRepo } from './marg-package.js'

/** The databases `marg new --database=…` knows. */
export const newAppDatabases = ['sqlite', 'pgsql', 'mysql', 'mariadb'] as const
export type NewAppDatabase = (typeof newAppDatabases)[number]

/**
 * `marg new --auth=…`: `api` (the default) adds ready auth endpoints as app code, like Laravel's
 * starter kits; `none` keeps only the core (the user model, migrations, `Auth`, sessions, tokens).
 */
export const newAppAuths = ['api', 'none'] as const
export type NewAppAuth = (typeof newAppAuths)[number]

/** The files of the `--auth=api` scaffold (left out with `--auth=none`). */
export const authScaffoldFiles = [
  'src/http/controllers/AuthController.ts',
  'src/http/controllers/TokenController.ts',
  'src/http/requests/CreateTokenRequest.ts',
  'src/http/requests/LoginRequest.ts',
  'src/http/requests/RegisterRequest.ts',
  'tests/feature/auth.test.ts',
] as const

/**
 * `marg new --frontend=…`: `react` (the default) adds React + TypeScript + Vite + Tailwind in
 * `resources/`; `none` makes an API-only app. Vue, Svelte and an Inertia option may come later.
 */
export const newAppFrontends = ['react', 'none'] as const
export type NewAppFrontend = (typeof newAppFrontends)[number]

/** The files of the `--frontend=react` starter (left out with `--frontend=none`). */
export const frontendFiles = ['resources', 'vite.config.ts'] as const

/** The packages only the frontend uses. */
export const frontendPackages = [
  '@tailwindcss/vite',
  '@types/react',
  '@types/react-dom',
  '@vitejs/plugin-react',
  'react',
  'react-dom',
  'tailwindcss',
  'vite',
] as const

/** The frontend's type check in the `check` script. */
const frontendTypeCheck = ' && tsc --noEmit --project resources/js'

/** `--auth=none` with the React frontend: the page does not ask for the user (no `/api/user`). */
const appPageWithoutAuth: readonly [string, string][] = [
  ["import { ApiError, api } from './lib/api'", "import { api } from './lib/api'"],
  ['\ninterface User {\n  id: number\n  name: string\n  email: string\n}\n', ''],
  ["  const [user, setUser] = useState('…')\n", ''],
  [
    "    api<User>('/api/user')\n" +
      '      .then((body) => setUser(body.name))\n' +
      '      .catch((error) => {\n' +
      "        setUser(error instanceof ApiError && error.status === 401 ? 'a guest' : 'unknown')\n" +
      '      })\n',
    '',
  ],
  ['          <Row label="GET /api/user" value={user} />\n', ''],
]

/** `routes/api.ts` without the auth scaffold's routes. */
const routesWithoutAuth = `import { Route } from 'marg/http'
import { HelloController } from '../src/http/controllers/HelloController.js'

Route.get('/hello', [HelloController, 'index'])
`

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
  /** `api` (default): the auth endpoints as app code; `none`: only the core. */
  readonly auth?: NewAppAuth
  /** `react` (default): React + Vite + Tailwind in `resources/`; `none`: no frontend. */
  readonly frontend?: NewAppFrontend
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
  const example = useDatabase(readFileSync(join(appFolder, '.env.example'), 'utf8'), database, name)
  writeFileSync(join(appFolder, '.env.example'), example)
  // Like `laravel new`: the app gets its own key (it signs the session cookies).
  writeFileSync(join(appFolder, '.env'), withEnvValue(example, 'APP_KEY', generateAppKey()))
  const withAuth = (options.auth ?? 'api') === 'api'
  const withFrontend = (options.frontend ?? 'react') === 'react'
  if (!withAuth) removeAuthScaffold(appFolder, withFrontend)
  if (!withFrontend) removeFrontend(appFolder)
  const marg = margDependency(packageManager, log)
  writeAppPackageJson(appFolder, name, marg, withFrontend)
  if (/^https?:\/\//.test(marg)) {
    // npm 12 installs a package from a URL only when the project allows it.
    writeFileSync(
      join(appFolder, '.npmrc'),
      '# marg comes from a URL (see package.json) until it is on npm. Remove this line then.\nallow-remote=root\n',
    )
  }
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
  log(`\nDone. Next:\n  cd ${folderToEnter}\n  marg dev`)
  return appFolder
}

/** `--auth=none`: removes the auth endpoints (controllers, request classes, routes). */
function removeAuthScaffold(appFolder: string, withFrontend: boolean) {
  for (const file of authScaffoldFiles) rmSync(join(appFolder, file), { force: true })
  const requests = join(appFolder, 'src/http/requests')
  if (existsSync(requests) && readdirSync(requests).length === 0)
    rmSync(requests, { recursive: true })
  writeFileSync(join(appFolder, 'routes/api.ts'), routesWithoutAuth)
  // The named routes were the auth routes: none are left.
  writeFileSync(join(appFolder, routeTypesFile), renderRouteTypes([]))
  if (withFrontend) {
    const page = join(appFolder, 'resources/js/App.tsx')
    writeFileSync(page, replaceExactly(readFileSync(page, 'utf8'), appPageWithoutAuth))
  }
}

/** `--frontend=none`: removes the frontend (files, packages, its part of AGENTS.md). */
function removeFrontend(appFolder: string) {
  for (const file of frontendFiles) rmSync(join(appFolder, file), { recursive: true, force: true })
  const agentsFile = join(appFolder, 'AGENTS.md')
  const agents = readFileSync(agentsFile, 'utf8')
    // The "Frontend" section, up to the next section.
    .replace(/^## Frontend\n[\s\S]*?(?=^## )/m, '')
    // Its lines in "Commands" and "Where things go".
    .replace(/^(marg dev|resources\/).*\n/gm, '')
  writeFileSync(agentsFile, agents)
}

/** Replaces each text once; a text that is missing means the starter changed (a Marg bug). */
function replaceExactly(text: string, replacements: readonly [string, string][]) {
  let result = text
  for (const [from, to] of replacements) {
    if (!result.includes(from))
      throw new Error(`The starter changed: cannot find ${JSON.stringify(from)}.`)
    result = result.replace(from, to)
  }
  return result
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

/** The version of `marg` the new app depends on (see `margDependencySpec`). */
function margDependency(packageManager: PackageManager, log: (line: string) => void) {
  const spec = margDependencySpec({
    packageManager,
    fromRepo: runsFromMargRepo(),
    version: margVersion(),
    packageSpec: process.env.MARG_PACKAGE_SPEC,
  })
  if (!spec.startsWith('^')) log(`The app will use marg from ${spec}`)
  return spec
}

/**
 * The `marg` entry in a new app's package.json:
 * - an installed marg (from npm): `^<version>`, like `^0.1.0`;
 * - marg run from the Marg repo: a link to the local package (the code you are working on);
 * - `MARG_PACKAGE_SPEC` set: exactly that, like `file:/path/to/marg-0.1.0.tgz` or a URL. The
 *   installed `marg` command (launcher/) sets it to the package file of its GitHub release.
 */
export function margDependencySpec(options: {
  readonly packageManager: 'pnpm' | 'npm'
  readonly fromRepo: boolean
  readonly version: string
  readonly packageSpec?: string | undefined
}) {
  if (options.packageSpec !== undefined && options.packageSpec !== '') return options.packageSpec
  if (!options.fromRepo) return `^${options.version}`
  const protocol = options.packageManager === 'pnpm' ? 'link' : 'file'
  return `${protocol}:${margPackageDirectory}`
}

function writeAppPackageJson(
  appFolder: string,
  name: string,
  margVersion: string,
  withFrontend: boolean,
) {
  const file = join(appFolder, 'package.json')
  const packageJson: {
    name: string
    scripts: Record<string, string>
    dependencies: Record<string, string>
    devDependencies: Record<string, string>
  } = JSON.parse(readFileSync(file, 'utf8'))
  packageJson.name = name
  packageJson.dependencies.marg = margVersion
  if (!withFrontend) {
    for (const name of frontendPackages) {
      delete packageJson.dependencies[name]
      delete packageJson.devDependencies[name]
    }
    packageJson.scripts.check = (packageJson.scripts.check ?? '').replace(frontendTypeCheck, '')
  }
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
