import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { frontendBuildFolder } from '../vite/index.js'
import { prepareAppCode } from './app-commands.js'
import { findViteConfig } from './dev.js'
import { findTypeScriptCompiler, outputFolder } from './serve.js'

export interface BuildOptions {
  /** The start-up check to run (default: `check-app.js` next to this file). For Marg's tests. */
  readonly checkAppScript?: string
}

/**
 * `marg build`: checks that `database/types.ts` matches the migrations and `routes/types.ts` the
 * route files (like a lock file check),
 * compiles the app to `dist/` with its TypeScript compiler, then saves the constructor types of
 * its classes (and the types of their method parameters, and the policy each model names in its
 * extends line) in `dist/bootstrap/cache/injection.json`. Production starts from that list and
 * never reads (or parses) the source. It then checks that every parameter can be filled, like
 * start-up does. With a frontend (a `vite.config.ts`), Vite then builds it into `public/build/`.
 */
export async function build(
  appFolder: string,
  log: (line: string) => void = console.log,
  options: BuildOptions = {},
) {
  const checkApp = options.checkAppScript ?? join(import.meta.dirname, 'check-app.js')
  if (!existsSync(join(appFolder, 'bootstrap', 'app.ts'))) {
    throw new Error('Run `marg build` inside a Marg app (a folder with bootstrap/app.ts).')
  }

  // Marg's own checks first (routes, parameters, route model binding), on a quick compile: their
  // messages say what to fix, and a stale routes/types.ts or a type error often follows from them.
  checkAppFirst(appFolder, checkApp)

  // Like a lock file check: database/types.ts must match the migrations.
  const { useTypeScriptSource } = await import('./app-source.js')
  useTypeScriptSource()
  const { checkTypesForBuild } = await import('./database.js')
  await checkTypesForBuild(appFolder, log)
  // And routes/types.ts must match the route files.
  const { checkRouteTypesForBuild } = await import('./route-types.js')
  await checkRouteTypesForBuild(appFolder, log)

  const typescriptCompiler = findTypeScriptCompiler(appFolder)

  // Start clean, so files deleted from src/ do not live on in dist/.
  rmSync(join(appFolder, outputFolder), { recursive: true, force: true })
  const compile = spawnSync(
    process.execPath,
    [
      typescriptCompiler,
      '--project',
      'tsconfig.json',
      ...(process.stdout.isTTY ? ['--pretty'] : []),
    ],
    { cwd: appFolder, stdio: 'inherit' },
  )
  if (compile.status !== 0) {
    throw new Error('The TypeScript compiler found errors. Fix them and run `marg build` again.')
  }

  // Loaded here, so the parser is only loaded when it is needed.
  const { saveInjectionList } = await import('../core/read-source.js')
  const listFile = saveInjectionList({
    directory: join(appFolder, outputFolder),
    extension: '.js',
  })
  log(
    `Built the app in ${outputFolder}/. Parameter types (injection, request classes): ${relative(appFolder, listFile)}`,
  )

  // Parameters nothing fills would stop the app when it starts in production: say it now.
  runCheckApp(appFolder, checkApp, join(appFolder, outputFolder), [])

  // The frontend (when the app has one): Vite writes it to public/build/.
  if (findViteConfig(appFolder) !== undefined) {
    const vite = spawnSync(process.execPath, [findViteCommand(appFolder), 'build'], {
      cwd: appFolder,
      stdio: 'inherit',
    })
    if (vite.status !== 0) {
      throw new Error(
        'Vite could not build the frontend. Fix the errors and run `marg build` again.',
      )
    }
    log(`Built the frontend in ${frontendBuildFolder}/.`)
  }
}

/**
 * Runs the start-up checks (`check-app.js`) on the app compiled without a type check, so their
 * errors come before staleness and TypeScript errors. Stops `marg build` when the app would not
 * start.
 */
function checkAppFirst(appFolder: string, checkApp: string) {
  const prepared = prepareAppCode(appFolder)
  if (prepared === undefined) return
  try {
    runCheckApp(appFolder, checkApp, prepared.code.directory, ['--quiet'])
  } finally {
    prepared.cleanup()
  }
}

/**
 * Runs `check-app.js` on compiled code. Exit code 3: the app would not start. Any other failure
 * (the file is missing, it crashed) also stops the build: the checks are never skipped quietly.
 */
function runCheckApp(appFolder: string, checkApp: string, code: string, flags: string[]) {
  const checked = spawnSync(process.execPath, ['--enable-source-maps', checkApp, code, ...flags], {
    cwd: appFolder,
    stdio: 'inherit',
  })
  if (checked.status === 3) {
    throw new Error('The app would not start. Fix this and run `marg build` again.')
  }
  if (checked.status !== 0) {
    const why = checked.error?.message ?? `exit code ${checked.status ?? checked.signal}`
    throw new Error(
      `marg build could not run Marg's start-up checks (${why}) with ${checkApp}. ` +
        'The build stops rather than skip them: fix the error above, or reinstall marg.',
    )
  }
}

/** The app's own Vite command (from its node_modules). */
function findViteCommand(appFolder: string) {
  const require = createRequire(join(appFolder, 'package.json'))
  let packageJsonFile: string
  try {
    packageJsonFile = require.resolve('vite/package.json')
  } catch {
    throw new Error('Vite is not installed in this app. Run `pnpm install` (or `npm install`).')
  }
  const { bin }: { bin: { vite: string } } = JSON.parse(readFileSync(packageJsonFile, 'utf8'))
  return join(dirname(packageJsonFile), bin.vite)
}
