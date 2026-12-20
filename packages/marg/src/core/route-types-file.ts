/**
 * `routes/types.ts`: the app's named routes, for the types of `route()`. `marg route:types` writes
 * it from the route files, like `database/types.ts` from the migrations. It is committed, so the
 * editor and CI know the names without running anything.
 */
import { type NamedRoute, NamedRoutes } from '../http/route-url.js'
import { appCodeToken } from './app-code.js'
import { findAppFolder, loadEnvFile } from './app-folder.js'
import { Clock, clockToken } from './clock.js'
import { loadConfig, loadedConfigToken } from './config.js'
import { type AppCode, loadRoutes } from './discovery.js'
import { startFacadeRoot, stopFacadeRoot } from './facade.js'

export { renderRouteTypes, routeTypesDifferences, routeTypesFile } from './route-types-text.js'

/**
 * The app's named routes, read from its route files (no server, no database). Two routes with
 * one name are an error that names both.
 */
export async function readNamedRoutes(code: AppCode): Promise<NamedRoute[]> {
  loadEnvFile(findAppFolder(code.directory))
  const facades = startFacadeRoot()
  // Route files rarely read the config, and a build server may not have all of it (a key only
  // production has): without it, `Config` is just not ready while the route files load.
  const config = await loadConfig(code).catch(() => undefined)
  if (config !== undefined) facades.bind(loadedConfigToken, config)
  facades.bind(appCodeToken, code)
  facades.bind(clockToken, new Clock())
  try {
    return new NamedRoutes(await loadRoutes(code)).list()
  } finally {
    stopFacadeRoot(facades)
  }
}
