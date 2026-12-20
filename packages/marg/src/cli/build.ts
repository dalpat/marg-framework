import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { frontendBuildFolder } from '../vite/index.js'
import { findViteConfig } from './dev.js'
import { findTypeScriptCompiler, outputFolder } from './serve.js'

/**
 * `marg build`: checks that `database/types.ts` matches the migrations and `routes/types.ts` the
 * route files (like a lock file check),
 * compiles the app to `dist/` with its TypeScript compiler, then saves the constructor types of
 * its classes (and the types of their method parameters, and the policy each model names in its
 * extends line) in `dist/bootstrap/cache/injection.json`. Production starts from that list and
 * never reads (or parses) the source. It then checks that every parameter can be filled, like
 * start-up does. With a frontend (a `vite.config.ts`), Vite then builds it into `public/build/`.
 */
export async function build(appFolder: string, log: (line: string) => void = console.log) {
  if (!existsSync(join(appFolder, 'bootstrap', 'app.ts'))) {
    throw new Error('Run `marg build` inside a Marg app (a folder with bootstrap/app.ts).')
  }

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
  const checked = spawnSync(
    process.execPath,
    [
      '--enable-source-maps',
      join(import.meta.dirname, 'check-app.js'),
      join(appFolder, outputFolder),
    ],
    { cwd: appFolder, stdio: 'inherit' },
  )
  if (checked.status === 3) {
    throw new Error('The built app would not start. Fix this and run `marg build` again.')
  }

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
