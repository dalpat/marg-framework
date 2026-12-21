import { join } from 'node:path'
import type { Type } from '@nestjs/common'
import { appCodeToken } from './app-code.js'
import { findAppFolder, loadEnvFile } from './app-folder.js'
import { Clock, clockToken } from './clock.js'
import { loadConfig, loadedConfigToken } from './config.js'
import { type AppCode, findControllers, findPolicies, loadRoutes } from './discovery.js'
import { debugInProductionWarning } from './errors.js'
import { startFacadeRoot, stopFacadeRoot } from './facade.js'
import { prepareInjection } from './injection.js'
import { loadInjectionList } from './injection-list.js'
import {
  applyRoutesToControllers,
  checkAllRouteConflicts,
  makeNestController,
} from './nest-routes.js'
import { bindingProblems, planRouteBindings } from './route-bindings.js'
import { loadBootstrapFile } from './start-app.js'

/**
 * Checks the parameters of the app's classes and controller methods the way start-up does, with
 * the same `InjectionError`, but starts nothing: no database, no cache, no server. Returns the
 * warnings (`APP_DEBUG=true` in production too). `marg build` uses it, so a mistake does not
 * wait for the first production start.
 */
export async function checkAppParameters(code: AppCode): Promise<readonly string[]> {
  loadEnvFile(findAppFolder(code.directory))
  const config = await loadConfig(code)
  const facades = startFacadeRoot()
  facades.bind(loadedConfigToken, config)
  facades.bind(appCodeToken, code)
  facades.bind(clockToken, new Clock())
  try {
    const app = await loadBootstrapFile(join(code.directory, 'bootstrap', `app${code.extension}`))
    const routes = await loadRoutes(code)
    applyRoutesToControllers(routes)
    const controllers = new Set([
      ...routes.map((route) => route.controller),
      ...(await findControllers(code)),
    ])
    for (const controller of controllers) makeNestController(controller)
    checkAllRouteConflicts(routes, controllers)
    const list = await loadInjectionList(code)
    const { policies } = await findPolicies(code, list)
    const { warnings, methodParameters } = await prepareInjection(
      code,
      app.options.imports ?? [],
      [...controllers],
      policies as readonly Type[],
      list,
      routes,
    )
    const plan = await planRouteBindings(routes, methodParameters)
    const problem = bindingProblems(plan)
    if (problem !== undefined) throw problem
    // The .env `marg build` sees: often the server's own, so say it now too.
    const debugInProduction = config.app.debug && config.app.env === 'production'
    return [...(debugInProduction ? [debugInProductionWarning] : []), ...warnings, ...plan.warnings]
  } finally {
    stopFacadeRoot(facades)
  }
}
