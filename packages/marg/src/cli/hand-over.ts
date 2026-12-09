import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { margPackageDirectory } from './marg-package.js'

interface PackageJson {
  name?: string
  bin?: string | Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

/**
 * Inside an app, the global `marg` command hands over to the app's own `marg` (in its
 * node_modules), so each app keeps its own version. Returns the path of the app's `marg` command,
 * or `undefined` when this `marg` should do the work itself.
 */
export function findAppMargCommand(startFolder: string): string | undefined {
  const appFolder = findAppFolder(startFolder)
  if (appFolder === undefined) return undefined

  const appMarg = join(appFolder, 'node_modules', 'marg')
  if (!existsSync(join(appMarg, 'package.json'))) return undefined
  if (realpathSync(appMarg) === realpathSync(margPackageDirectory)) return undefined

  const { bin } = readPackageJson(join(appMarg, 'package.json'))
  const command = typeof bin === 'string' ? bin : bin?.marg
  return command === undefined ? undefined : join(appMarg, command)
}

/** The nearest folder (going up) whose package.json depends on marg. */
function findAppFolder(startFolder: string) {
  for (let folder = startFolder; ; folder = dirname(folder)) {
    const packageJsonFile = join(folder, 'package.json')
    if (existsSync(packageJsonFile)) {
      const packageJson = readPackageJson(packageJsonFile)
      if (packageJson.name === 'marg') return undefined
      if (packageJson.dependencies?.marg ?? packageJson.devDependencies?.marg) return folder
    }
    if (dirname(folder) === folder) return undefined
  }
}

function readPackageJson(file: string): PackageJson {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
}
