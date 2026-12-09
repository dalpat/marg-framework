import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Controller } from '../http/controller.js'
import {
  type ControllerClass,
  collectRoutes,
  joinPaths,
  type RouteDefinition,
} from '../http/route.js'
import { hasNestControllerDecorator } from './nest-routes.js'

/** Where the app's code is, and which file extension it uses (`.js` when compiled). */
export interface AppCode {
  /** The folder that holds `bootstrap/`, `routes/` and `src/`. */
  readonly directory: string
  /** `.js` for compiled code, `.ts` when a TypeScript runner (like Vitest) loads the source. */
  readonly extension: string
}

/** Route files and the path prefix of their routes. */
const routeFiles = [
  { name: 'api', prefix: '/api' },
  { name: 'web', prefix: '/' },
] as const

/** Routes per route file. A module runs only once per process, so its routes are kept here. */
const routesByFile = new Map<string, RouteDefinition[]>()

/** Loads `routes/api` (paths start with `/api`) and `routes/web` (no prefix), if they exist. */
export async function loadRoutes(code: AppCode) {
  const routes: RouteDefinition[] = []
  for (const { name, prefix } of routeFiles) {
    const file = join(code.directory, 'routes', `${name}${code.extension}`)
    if (!existsSync(file)) continue

    let fileRoutes = routesByFile.get(file)
    if (fileRoutes === undefined) {
      fileRoutes = await collectRoutes(() => import(pathToFileURL(file).href))
      routesByFile.set(file, fileRoutes)
    }
    routes.push(...fileRoutes.map((route) => ({ ...route, path: joinPaths(prefix, route.path) })))
  }
  return routes
}

/**
 * Finds the controller classes in `src/http/controllers`: classes that extend Marg's `Controller`
 * and classes with Nest's `@Controller()` decorator. This scan runs in development.
 */
export async function findControllers(code: AppCode) {
  const folder = join(code.directory, 'src', 'http', 'controllers')
  if (!existsSync(folder)) return []

  const files = (await readdir(folder, { recursive: true }))
    .filter((file) => file.endsWith(code.extension) && !file.endsWith(`.d${code.extension}`))
    .sort()

  const controllers: ControllerClass[] = []
  for (const file of files) {
    const exports: Record<string, unknown> = await import(pathToFileURL(join(folder, file)).href)
    for (const value of Object.values(exports)) {
      if (isControllerClass(value)) controllers.push(value)
    }
  }
  return controllers
}

function isControllerClass(value: unknown): value is ControllerClass {
  if (typeof value !== 'function' || !/^class[\s{]/.test(Function.prototype.toString.call(value))) {
    return false
  }
  const candidate = value as ControllerClass
  return candidate.prototype instanceof Controller || hasNestControllerDecorator(candidate)
}
