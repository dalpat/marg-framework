/**
 * `marg route:types`: writes `routes/types.ts` (the named routes, for the types of `route()`) from
 * the route files, like `marg db:types` writes `database/types.ts` from the migrations. `--check`
 * and `marg build` fail when it is out of date.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AppCode } from '../core/discovery.js'
import type { RouteTypes } from '../core/route-types-file.js'
import { prepareAppCode } from './app-commands.js'

export interface RouteTypesOptions {
  readonly appFolder: string
  /** `--check`: write nothing; fail when `routes/types.ts` does not match the routes. */
  readonly check?: boolean
  /**
   * For `marg serve`, after each compile: say nothing when the file is up to date, and make no
   * file for an app without named routes.
   */
  readonly quiet?: boolean
  /** The code to read the routes from (`marg serve`: its `dist/`). Default: compiled now. */
  readonly code?: AppCode
  readonly log?: (line: string) => void
}

/** `marg route:types [--check]`. Returns the exit code. */
export async function routeTypes(options: RouteTypesOptions): Promise<number> {
  const log = options.log ?? console.log
  const { routeTypesFile, renderRouteTypes } = await import('../core/route-types-file.js')
  if (options.check === true) {
    const problem = await routeTypesProblem(options.appFolder, log)
    if (problem === undefined) return 0
    log(problem)
    return 1
  }
  const { routes, models } = await namedRoutes(options.appFolder, 'route:types', options.code)
  const file = join(options.appFolder, routeTypesFile)
  const text = renderRouteTypes(routes, models)
  if (existsSync(file) && readFileSync(file, 'utf8') === text) {
    if (options.quiet !== true) log(`${routeTypesFile} is up to date.`)
    return 0
  }
  if (options.quiet === true && routes.length === 0 && models.length === 0 && !existsSync(file)) {
    return 0
  }
  writeFileSync(file, text)
  log(`Wrote ${routeTypesFile} from the routes.`)
  return 0
}

/**
 * `marg route:types --check` and `marg build`: `undefined` when `routes/types.ts` matches the
 * routes, else a short message that says what differs and what to run. An app made before named
 * routes has no file: it passes until it names a route.
 */
export async function routeTypesProblem(
  appFolder: string,
  log: (line: string) => void,
): Promise<string | undefined> {
  const { routeTypesFile, renderRouteTypes, routeTypesDifferences } = await import(
    '../core/route-types-file.js'
  )
  const { routes, models } = await namedRoutes(appFolder, 'route:types --check')
  const file = join(appFolder, routeTypesFile)
  if (!existsSync(file)) {
    if (routes.length === 0 && models.length === 0) {
      log(`No named routes, so ${routeTypesFile} is not needed.`)
      return undefined
    }
    return `${routeTypesFile} does not exist. Run \`marg route:types\`, then commit it.`
  }
  const existing = readFileSync(file, 'utf8')
  if (existing === renderRouteTypes(routes, models)) {
    log(`${routeTypesFile} matches the routes.`)
    return undefined
  }
  const differences = routeTypesDifferences(existing, routes)
  return [
    `${routeTypesFile} does not match the routes:`,
    ...(differences.length > 0
      ? differences.map((difference) => `  ${difference}`)
      : ['  the bound models differ, or the file was edited by hand']),
    'Run `marg route:types`, then commit it.',
  ].join('\n')
}

/**
 * `marg build` runs this first: fails with the `--check` message when `routes/types.ts` does not
 * match the routes. Apps without a routes/ folder pass.
 */
export async function checkRouteTypesForBuild(appFolder: string, log: (line: string) => void) {
  if (!existsSync(join(appFolder, 'routes'))) return
  const problem = await routeTypesProblem(appFolder, log)
  if (problem !== undefined) throw new Error(problem)
}

/**
 * The app's named routes and bound models: its code compiled (development) or `dist/`
 * (production), then read.
 */
async function namedRoutes(
  appFolder: string,
  command: string,
  code?: AppCode,
): Promise<RouteTypes> {
  if (code !== undefined) {
    const { readRouteTypes } = await import('../core/route-types-file.js')
    return readRouteTypes(code)
  }
  const prepared = prepareAppCode(appFolder)
  if (prepared === undefined) {
    throw new Error(`Run \`marg ${command}\` inside a Marg app (a folder with bootstrap/app.ts).`)
  }
  try {
    const { readRouteTypes } = await import('../core/route-types-file.js')
    return await readRouteTypes(prepared.code)
  } finally {
    prepared.cleanup()
  }
}
