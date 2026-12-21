import { join } from 'node:path'
import { RequestMethod } from '@nestjs/common'
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js'
import { CsrfExcept } from '../auth/csrf.js'
import { isApiPath } from '../auth/stateful.js'
import { describeMiddleware, type MiddlewareUse, toMiddlewareUses } from '../http/middleware.js'
import type { ControllerClass } from '../http/route.js'
import { joinPaths } from '../http/route.js'
import { appCodeToken } from './app-code.js'
import { findAppFolder, loadEnvFile } from './app-folder.js'
import { Clock, clockToken } from './clock.js'
import { loadConfig, loadedConfigToken } from './config.js'
import { type AppCode, findControllers, loadRoutes } from './discovery.js'
import { startFacadeRoot, stopFacadeRoot } from './facade.js'
import { readMethodParameters } from './injection.js'
import { methodMiddleware } from './middleware-chain.js'
import { readNestModules } from './nest-modules.js'
import { applyRoutesToControllers, makeNestController } from './nest-routes.js'
import { planRouteBindings } from './route-bindings.js'
import { compareRoutePaths } from './route-conflicts.js'
import { loadBootstrapFile } from './start-app.js'

/** One route, as `marg route:list` shows it. */
export interface RouteListEntry {
  /** `GET`, `POST`, … */
  readonly method: string
  /** `/api/posts/:post` */
  readonly path: string
  /** The route's name (`posts.show`), for `route()`; `undefined` when it has none. */
  readonly name?: string
  /** `PostController.show` */
  readonly action: string
  /**
   * What runs before the controller, in order: Nest guards (`@UseGuards()`, by class name), then
   * middleware (`global`, the route file's group, `Route.group()`'s, the route's own): `auth`,
   * `EnsureSubscribed`, `EnsureRole:admin`.
   */
  readonly middleware: readonly string[]
  /**
   * `web`: cookies + CSRF always. `api`: stateless (Bearer tokens, no CSRF), except requests from
   * the app's own frontend, which use cookies + CSRF.
   */
  readonly kind: 'web' | 'api'
  /** The path is in `createApp({ csrf: { except } })`: it skips the CSRF check. */
  readonly csrfExcept: boolean
  /** Route model binding: each bound parameter, its model and the column it is looked up by. */
  readonly bindings?: readonly RouteListBinding[]
  /** `false` after `.withoutScopedBindings()`: nested models are not checked. */
  readonly scopedBindings?: false
}

/** One bound route parameter: `{ parameter: 'post', model: 'Post', column: 'slug' }`. */
export interface RouteListBinding {
  readonly parameter: string
  readonly model: string
  readonly column: string
}

const methodOrder = ['GET', 'HEAD', 'POST', 'PUT', 'PUT|PATCH', 'PATCH', 'DELETE', 'OPTIONS']

/**
 * Every route of the app, sorted by path: from the left, a fixed segment comes before a
 * parameter, and a parameter before a wildcard. Of two routes that can match one URL, the one
 * listed first wins (the most specific). Every route of the app, the way Nest will register them: Marg applies the route files to the
 * controllers (as at start-up), then reads Nest's own route data from every controller (route
 * files, `@Get()`-style controllers in `src/http/controllers`, and controllers of the Nest modules
 * in `createApp({ imports })`). No database and no server are needed.
 */
export async function listRoutes(code: AppCode): Promise<RouteListEntry[]> {
  const appFolder = findAppFolder(code.directory)
  loadEnvFile(appFolder)
  const config = await loadConfig(code)
  const facades = startFacadeRoot()
  facades.bind(loadedConfigToken, config)
  facades.bind(appCodeToken, code)
  facades.bind(clockToken, new Clock())
  try {
    const app = await loadBootstrapFile(join(code.directory, 'bootstrap', `app${code.extension}`))
    const routes = await loadRoutes(code)
    const appMiddleware = app.options.middleware ?? {}
    const patchToo = applyRoutesToControllers(routes, appMiddleware)
    // Route model binding, as start-up plans it (its mistakes are start-up's to report).
    const plan = await planRouteBindings(routes, await readMethodParameters(code))
    const bound = new Map(
      plan.routes.map(({ route, bindings }) => [
        `${route.method} ${route.path}`,
        bindings.map(({ parameter, model, column }) => ({ parameter, model: model.name, column })),
      ]),
    )
    const unscoped = new Set(
      routes
        .filter((route) => route.scopeBindings === false)
        .map((route) => `${route.method} ${route.path}`),
    )
    const names = new Map<string, string>(
      routes.flatMap((route) =>
        route.name === undefined ? [] : [[`${route.method} ${route.path}`, route.name] as const],
      ),
    )
    const global = toMiddlewareUses(
      appMiddleware.global ?? [],
      'bootstrap/app.ts: middleware.global',
    )
    const csrfExcept = new CsrfExcept(app.options.csrf?.except ?? [])
    const modules = await readNestModules(app.options.imports ?? [])
    const controllers = new Set<ControllerClass>([
      ...routes.map((route) => route.controller),
      ...(await findControllers(code)),
      ...(modules.controllers as ReadonlySet<ControllerClass>),
    ])
    const entries: RouteListEntry[] = []
    for (const controller of controllers) {
      makeNestController(controller)
      for (const entry of controllerRoutes(controller, global, csrfExcept)) {
        const withName = (method: string) => {
          const key = `${method.split('|')[0]} ${entry.path}`
          const name = names.get(key)
          const bindings = bound.get(key)
          const { path, action, middleware, kind, csrfExcept } = entry
          return {
            method,
            path,
            ...(name === undefined ? {} : { name }),
            action,
            middleware,
            kind,
            csrfExcept,
            ...(bindings === undefined ? {} : { bindings }),
            ...(unscoped.has(key) ? { scopedBindings: false as const } : {}),
          }
        }
        // A resource's update(): Express sends PATCH to it too. One row, like Laravel's.
        const both = entry.method === 'PUT' && patchToo.has(entry.path)
        entries.push(withName(both ? 'PUT|PATCH' : entry.method))
      }
    }
    return entries.sort(
      (a, b) =>
        compareRoutePaths(a.path, b.path) ||
        methodOrder.indexOf(a.method) - methodOrder.indexOf(b.method),
    )
  } finally {
    stopFacadeRoot(facades)
  }
}

/** The routes Nest reads from one controller: its path(s) × each method's path(s). */
function controllerRoutes(
  controller: ControllerClass,
  global: readonly MiddlewareUse[],
  csrfExcept: CsrfExcept,
): RouteListEntry[] {
  const prefixes = paths(Reflect.getMetadata(PATH_METADATA, controller))
  const classGuards = guardNames(Reflect.getMetadata(GUARDS_METADATA, controller))
  const entries: RouteListEntry[] = []
  for (const name of methodNames(controller)) {
    const handler = (controller.prototype as Record<string, unknown>)[name] as object
    const method: unknown = Reflect.getMetadata(METHOD_METADATA, handler)
    if (typeof method !== 'number') continue
    const middleware = [
      ...new Set([...classGuards, ...guardNames(Reflect.getMetadata(GUARDS_METADATA, handler))]),
      ...[...global, ...methodMiddleware(handler)].map(describeMiddleware),
    ]
    for (const prefix of prefixes) {
      for (const path of paths(Reflect.getMetadata(PATH_METADATA, handler))) {
        const fullPath = joinPaths(prefix, path)
        entries.push({
          method: RequestMethod[method] ?? String(method),
          path: fullPath,
          action: `${controller.name}.${name}`,
          middleware,
          kind: isApiPath(fullPath) ? 'api' : 'web',
          csrfExcept: csrfExcept.matchesRoute(fullPath),
        })
      }
    }
  }
  return entries
}

function paths(value: unknown): string[] {
  if (Array.isArray(value)) return value.length === 0 ? ['/'] : value.map(String)
  return [typeof value === 'string' ? value : '/']
}

/** Nest guards, by their class name. */
function guardNames(guards: unknown): string[] {
  if (!Array.isArray(guards)) return []
  return guards.map((guard: unknown) => {
    if (typeof guard === 'function') return guard.name
    return (guard as object).constructor.name
  })
}

/** The method names of a class and its parents (not `Object`'s). */
function methodNames(controller: ControllerClass) {
  const names = new Set<string>()
  for (
    let prototype: object | null = controller.prototype;
    prototype !== null && prototype !== Object.prototype;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    for (const name of Object.getOwnPropertyNames(prototype)) {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, name)
      if (name !== 'constructor' && typeof descriptor?.value === 'function') names.add(name)
    }
  }
  return [...names]
}
