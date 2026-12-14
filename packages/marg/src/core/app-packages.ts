/**
 * One copy of Nest for the app and Marg, when the app is linked to a checkout of the Marg repo.
 *
 * An installed Marg finds Nest (a peer dependency) in the app's `node_modules`: one copy. A linked
 * Marg (`"marg": "link:…/packages/marg"`, what `marg new` writes in the repo) lives outside the
 * app, so Node would give it the copy in the repo's own `node_modules`. Nest then sees two
 * `HttpException` classes, and a `NotFoundException` from the app becomes a 500; guards, pipes,
 * `ModuleRef` and injection break the same way.
 *
 * So this file makes a linked Marg load its peer dependencies from the app, as if it was
 * installed there. It does its work when it is imported, and it must come before anything that
 * imports Nest: the `marg` command loads it first, and so does every `marg/…` entry point (that is
 * how tests get it: Vitest runs the imports of Marg's files one by one, in order).
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { margPackageDirectory, runsFromMargRepo } from '../cli/marg-package.js'

/** A package both Marg and the app have: the two folders. */
interface TwoCopies {
  readonly marg: string
  readonly app: string
}

/** Vitest and Vite are the programs that run: each takes care of its own one copy. */
const runners = ['vite', 'vitest']

/** Set once per process (or worker thread), also when tests load this file again. */
const done = Symbol.for('marg.appPackages')

if (!(done in globalThis) && runsFromMargRepo()) {
  Object.defineProperty(globalThis, done, { value: true })
  useAppPackages(process.cwd())
}

function useAppPackages(startFolder: string) {
  const appFolder = findLinkedApp(startFolder)
  if (appFolder === undefined) return
  const packages = twoCopies(appFolder)
  if (packages.size === 0) return

  const fromMarg = pathToFileURL(`${margPackageDirectory}${sep}`).href
  const fromApp = pathToFileURL(join(appFolder, 'package.json')).href
  try {
    registerHooks({
      resolve(specifier, context, nextResolve) {
        // Node: `import '@nestjs/common'` in one of Marg's files is looked up from the app.
        if (packages.has(packageName(specifier)) && context.parentURL?.startsWith(fromMarg)) {
          return nextResolve(specifier, { ...context, parentURL: fromApp })
        }
        // Vitest: Vite already looked it up, so the import is the path of a file in Marg's copy.
        const appFile = inAppCopy(specifier, packages)
        return nextResolve(appFile === undefined ? specifier : pathToFileURL(appFile).href, context)
      },
    })
  } catch {
    // Vitest's `vmThreads` and `vmForks` pools allow no hooks. Tests without an app still run;
    // `checkOneNest` stops the others with a clear message.
  }
}

/** The nearest folder (going up) whose `node_modules/marg` is a link to this Marg. */
function findLinkedApp(startFolder: string) {
  for (let folder = startFolder; ; folder = dirname(folder)) {
    if (realPath(join(folder, 'node_modules', 'marg')) === margPackageDirectory) return folder
    if (dirname(folder) === folder) return undefined
  }
}

/**
 * Marg's peer dependencies that the app has its own copy of. One the app does not have stays
 * Marg's (there is only one copy then).
 */
function twoCopies(appFolder: string) {
  const { peerDependencies }: { peerDependencies: Record<string, string> } = JSON.parse(
    readFileSync(join(margPackageDirectory, 'package.json'), 'utf8'),
  )
  const packages = new Map<string, TwoCopies>()
  for (const name of Object.keys(peerDependencies)) {
    if (runners.includes(name)) continue
    const marg = findPackage(margPackageDirectory, name)
    const app = findPackage(appFolder, name)
    if (app !== undefined && marg !== undefined && app !== marg) packages.set(name, { marg, app })
  }
  return packages
}

/** The folder of a package as code in `folder` sees it: the nearest `node_modules` that has it. */
function findPackage(folder: string, name: string): string | undefined {
  for (let current = folder; ; current = dirname(current)) {
    const found = realPath(join(current, 'node_modules', name))
    if (found !== undefined) return found
    if (dirname(current) === current) return undefined
  }
}

/** `@nestjs/common/constants.js` is in the package `@nestjs/common`. */
function packageName(specifier: string) {
  return specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/')
}

/** The same file in the app's copy, when `specifier` is the path of a file in Marg's copy. */
function inAppCopy(specifier: string, packages: ReadonlyMap<string, TwoCopies>) {
  if (!specifier.startsWith('file:') && !specifier.startsWith('/')) return undefined
  const file = specifier.startsWith('file:') ? fileURLToPath(specifier) : specifier
  for (const { marg, app } of packages.values()) {
    if (!file.startsWith(`${marg}${sep}`)) continue
    const appFile = join(app, file.slice(marg.length))
    // Another version may have other files. Then `checkOneNest` stops the app.
    return existsSync(appFile) ? appFile : undefined
  }
  return undefined
}

function realPath(path: string) {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

/**
 * Stops a linked app that still has two copies of Nest, for example because it was not started
 * with the `marg` command. Without this, the app would run and answer 500 where it should say 404.
 * `margNest`: the class Marg's own files imported (an import here could already give the app's).
 * @internal
 */
export async function checkOneNest(appFolder: string, margNest: { HttpException: unknown }) {
  if (!runsFromMargRepo()) return
  let appFile: string
  try {
    appFile = createRequire(join(appFolder, 'package.json')).resolve('@nestjs/common')
  } catch {
    return // The app has no Nest of its own, so there is one copy.
  }
  const app = (await import(pathToFileURL(appFile).href)) as { HttpException: unknown }
  if (app.HttpException === margNest.HttpException) return
  throw new TwoNestCopiesError(dirname(appFile))
}

/** The app cannot start: the app and Marg loaded different copies of Nest. */
export class TwoNestCopiesError extends Error {
  override readonly name = 'TwoNestCopiesError'

  constructor(appCopy: string) {
    super(
      [
        'The app cannot start: the app and Marg use two different copies of Nest, so exceptions,',
        'guards and injection would not work.',
        `  - the app uses ${appCopy}`,
        `  - Marg (linked from ${margPackageDirectory}) uses its own copy`,
        'Run the app with the `marg` command, in the app folder: `marg dev`, `marg serve`,',
        "`marg start` or `marg test`. Marg then uses the app's copy. In tests, do not use Vitest's",
        '`vmThreads` or `vmForks` pool.',
      ].join('\n'),
    )
  }
}
