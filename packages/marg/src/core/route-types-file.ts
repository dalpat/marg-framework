/**
 * `routes/types.ts`: the app's named routes, for the types of `route()`, and the models route
 * parameters bind, for `this.route('post')` and `.bindBy()`. `marg route:types` writes it from the
 * route files, like `database/types.ts` from the migrations. It is committed, so the editor and
 * CI know the names without running anything.
 */
import { existsSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { NamedRoutes } from '../http/route-url.js'
import { appCodeToken } from './app-code.js'
import { findAppFolder, loadEnvFile } from './app-folder.js'
import { Clock, clockToken } from './clock.js'
import { loadConfig, loadedConfigToken } from './config.js'
import { type AppCode, loadRoutes } from './discovery.js'
import { startFacadeRoot, stopFacadeRoot } from './facade.js'
import { readMethodParameters } from './injection.js'
import { sourceDirectory } from './read-source.js'
import { bindingProblems, planRouteBindings } from './route-bindings.js'
import type { NamedRouteType, RouteModelType } from './route-types-text.js'

export type { NamedRouteType, RouteModelType } from './route-types-text.js'
export { renderRouteTypes, routeTypesDifferences, routeTypesFile } from './route-types-text.js'

/** What `routes/types.ts` is made of. */
export interface RouteTypes {
  /** The named routes, with the models their parameters bind. */
  readonly routes: NamedRouteType[]
  /** Every route parameter that binds a model, named route or not. */
  readonly models: RouteModelType[]
}

/**
 * The app's named routes and bound models, read from its route files and the parameter types of
 * its controllers (no server, no database). Two routes with one name are an error that names both.
 */
export async function readRouteTypes(code: AppCode): Promise<RouteTypes> {
  const appFolder = findAppFolder(code.directory)
  loadEnvFile(appFolder)
  const facades = startFacadeRoot()
  // Route files rarely read the config, and a build server may not have all of it (a key only
  // production has): without it, `Config` is just not ready while the route files load.
  const config = await loadConfig(code).catch(() => undefined)
  if (config !== undefined) facades.bind(loadedConfigToken, config)
  facades.bind(appCodeToken, code)
  facades.bind(clockToken, new Clock())
  try {
    const definitions = await loadRoutes(code)
    const named = new NamedRoutes(definitions).list()
    // A mistake in the bindings is reported as start-up reports it (not left out of the file).
    const plan = await planRouteBindings(definitions, await readMethodParameters(code))
    const problem = bindingProblems(plan)
    if (problem !== undefined) throw problem
    const source = sourceDirectory(code)
    const routesFolder = join(appFolder, 'routes')
    const modelsByName = new Map<string, RouteModelType[]>()
    const models: RouteModelType[] = []
    // A parent the method does not take has no parameter type to say where its class is: the
    // file of the same class elsewhere, else src/models/<Name>.ts.
    const sources = new Map<unknown, { file: string; exportName: string }>()
    for (const { bindings } of plan.routes) {
      for (const binding of bindings) {
        if (binding.source !== undefined) sources.set(binding.model, binding.source)
      }
    }
    const sourceOf = (binding: (typeof plan.routes)[number]['bindings'][number]) => {
      const known = binding.source ?? sources.get(binding.model)
      if (known !== undefined) return known
      const file = `src/models/${binding.model.name}.ts`
      return existsSync(join(source, file)) ? { file, exportName: binding.model.name } : undefined
    }
    for (const { route, bindings } of plan.routes) {
      const types: RouteModelType[] = []
      for (const binding of bindings) {
        const where = sourceOf(binding)
        if (where === undefined) continue
        const file = relative(routesFolder, join(source, where.file)).split(sep).join('/')
        types.push({
          parameter: binding.parameter,
          from: (file.startsWith('.') ? file : `./${file}`).replace(
            /\.(m|c)?tsx?$/,
            (_extension, kind: string | undefined) => `.${kind ?? ''}js`,
          ),
          exportName: where.exportName,
          className: binding.model.name,
        })
      }
      models.push(...types)
      if (route.name !== undefined && types.length > 0) modelsByName.set(route.name, types)
    }
    return {
      routes: named.map((route) => {
        const bound = modelsByName.get(route.name)
        return bound === undefined ? route : { ...route, models: bound }
      }),
      models,
    }
  } finally {
    stopFacadeRoot(facades)
  }
}
