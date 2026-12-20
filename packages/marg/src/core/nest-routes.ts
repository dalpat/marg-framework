import {
  Delete,
  Get,
  Controller as NestController,
  Patch,
  Post,
  Put,
  RequestMethod,
} from '@nestjs/common'
import {
  CONTROLLER_WATERMARK,
  METHOD_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants.js'
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum.js'
import { describeMiddleware, type MiddlewareUse, toMiddlewareUses } from '../http/middleware.js'
import type { ControllerClass, HttpMethod, RouteDefinition } from '../http/route.js'
import { pathParameters } from '../http/route-url.js'
import type { AppMiddleware } from './app.js'
import { setMethodMiddleware } from './middleware-chain.js'
import { checkRouteConflicts, type RouteForConflicts } from './route-conflicts.js'

/** Nest's own method decorators, one per HTTP method. */
const nestMethodDecorators = {
  GET: Get,
  POST: Post,
  PUT: Put,
  PATCH: Patch,
  DELETE: Delete,
} satisfies Record<HttpMethod, (path: string[]) => MethodDecorator>

/** Controllers that Marg itself decorated, so a second start (for example in tests) is fine. */
const decoratedByMarg = new WeakSet<ControllerClass>()

/** True when the class has Nest's `@Controller()` decorator (the Nest way). */
export function hasNestControllerDecorator(controller: ControllerClass) {
  return Reflect.getOwnMetadata(CONTROLLER_WATERMARK, controller) === true
}

/** Makes a class a Nest controller with no routes of its own (its routes come from route files). */
export function makeNestController(controller: ControllerClass) {
  if (decoratedByMarg.has(controller)) return
  if (hasNestControllerDecorator(controller)) return
  NestController()(controller)
  decoratedByMarg.add(controller)
}

/**
 * Applies Nest's own decorators (`@Controller()`, `@Get(path)`, …) to the controllers, using the
 * routes from the route files. Nest then handles every request itself, so guards, pipes,
 * interceptors and exception filters keep working. Each method also gets its middleware: the
 * route file's group (`api` or `web`, from `createApp()`), then the route's own list.
 */
export function applyRoutesToControllers(
  routes: readonly RouteDefinition[],
  appMiddleware: AppMiddleware = {},
): ReadonlySet<string> {
  checkParameterNames(routes)
  const patchToo = new Set<string>()
  for (const [controller, controllerRoutes] of groupBy(routes, (route) => route.controller)) {
    if (hasNestControllerDecorator(controller) && !decoratedByMarg.has(controller)) {
      throw new Error(
        `${controller.name} has Nest's @Controller() decorator and is also used in a route file. ` +
          'Use one of the two: route files (the Marg way) or Nest decorators (the Nest way).',
      )
    }
    makeNestController(controller)

    for (const [action, actionRoutes] of groupBy(controllerRoutes, (route) => route.action)) {
      const methods = new Set(actionRoutes.map((route) => route.method))
      const [method] = methods
      if (method === undefined) continue
      const putAndPatch = methods.size === 2 && methods.has('PUT') && methods.has('PATCH')
      if (methods.size > 1 && !putAndPatch) {
        throw new Error(
          `${controller.name}.${action}() is used for more than one HTTP method (${[...methods].join(', ')}). ` +
            'Give each HTTP method its own controller method.',
        )
      }
      const descriptor = ownMethod(controller, action)
      const paths = (only?: HttpMethod) => [
        ...new Set(
          actionRoutes
            .filter((route) => only === undefined || route.method === only)
            .map((route) => route.path),
        ),
      ]
      if (putAndPatch) {
        // A resource's update(): Nest knows one HTTP method per controller method, so it gets
        // PUT, and Express also sends PATCH to the same handler (see `acceptPatchToo`).
        const put = paths('PUT')
        const patch = paths('PATCH')
        if (put.length !== patch.length || put.some((path) => !patch.includes(path))) {
          throw new Error(
            `${controller.name}.${action}() is used for PUT and PATCH on different paths ` +
              `(${put.map((path) => `PUT ${path}`).join(', ')}, ${patch.map((path) => `PATCH ${path}`).join(', ')}). ` +
              'Use the same path for both, or give each its own controller method.',
          )
        }
        nestMethodDecorators.PUT(put)(controller.prototype, action, descriptor)
        for (const path of put) patchToo.add(path)
      } else {
        nestMethodDecorators[method](paths())(controller.prototype, action, descriptor)
      }
      useMiddleware(controller, action, descriptor, actionRoutes, appMiddleware)
    }
  }
  return patchToo
}

/** Express's `put()` and `patch()`, as `acceptPatchToo` uses them. */
interface PutAndPatch {
  put(...args: unknown[]): unknown
  patch(...args: unknown[]): unknown
}

/**
 * Makes the HTTP adapter take PATCH too on these PUT paths, with the same handler: Nest registers
 * each PUT route on the adapter, and this registers the PATCH route right after it.
 */
export function acceptPatchToo(adapter: object, paths: ReadonlySet<string>) {
  if (paths.size === 0) return
  const target = adapter as PutAndPatch
  const put = target.put.bind(target)
  target.put = (...args: unknown[]) => {
    const result = put(...args)
    if (typeof args[0] === 'string' && paths.has(args[0])) target.patch(...args)
    return result
  }
}

/**
 * Keeps the route's middleware on the method, for the middleware interceptor. A method used by
 * more than one route must have the same middleware on each. Starting again (tests) sets it
 * again, not twice.
 */
function useMiddleware(
  controller: ControllerClass,
  action: string,
  descriptor: PropertyDescriptor,
  routes: readonly RouteDefinition[],
  appMiddleware: AppMiddleware,
) {
  const chains = routes.map((route) => routeMiddleware(route, appMiddleware))
  const first = chains[0] as MiddlewareUse[]
  const names = (chain: readonly MiddlewareUse[]) => chain.map(describeMiddleware).join(', ')
  const different = chains.findIndex((chain) => !sameMiddleware(chain, first))
  if (different !== -1) {
    const route = routes[different] as RouteDefinition
    throw new Error(
      `${controller.name}.${action}() is used by routes with different middleware ` +
        `(${(routes[0] as RouteDefinition).path}: [${names(first)}], ${route.path}: ` +
        `[${names(chains[different] as MiddlewareUse[])}]). Give each its own controller method.` +
        (routes.some((one) => one.resource !== undefined)
          ? ' For resources: give each resource its own controller (a subclass is enough), or the ' +
            'same middleware (one Route.group()).'
          : ''),
    )
  }
  setMethodMiddleware(descriptor.value as object, first)
}

/**
 * A route's middleware, ready to run: its file's group (`api` or `web`), then its groups', then
 * its own. The same middleware twice (with the same parameters) runs once, like Laravel.
 */
export function routeMiddleware(route: RouteDefinition, appMiddleware: AppMiddleware) {
  const fileGroup = route.file === undefined ? [] : (appMiddleware[route.file] ?? [])
  const uses = [
    ...toMiddlewareUses(fileGroup, `bootstrap/app.ts: middleware.${route.file}`),
    ...toMiddlewareUses(route.middleware, `routes/${route.file ?? 'api'}.ts`),
  ]
  return uniqueMiddleware(uses)
}

/** Without doubles: the first of the same middleware with the same parameters stays. */
export function uniqueMiddleware(uses: readonly MiddlewareUse[]) {
  const kept: MiddlewareUse[] = []
  for (const use of uses) {
    if (!kept.some((other) => sameMiddleware([other], [use]))) kept.push(use)
  }
  return kept
}

function sameMiddleware(a: readonly MiddlewareUse[], b: readonly MiddlewareUse[]) {
  return (
    a.length === b.length &&
    a.every((use, index) => {
      const other = b[index] as MiddlewareUse
      return (
        use.middleware === other.middleware &&
        JSON.stringify(use.parameters) === JSON.stringify(other.parameters)
      )
    })
  )
}

/** Wrappers Marg made for inherited methods -> the method as written. */
const wrappedMethods = new WeakMap<object, object>()

/** The method as written: for an inherited method, the base class's (not Marg's wrapper). */
export function writtenMethod(method: unknown): unknown {
  return typeof method === 'function' ? (wrappedMethods.get(method) ?? method) : method
}

/** A problem with the routes that stops start-up (and `marg build`). */
export class RouteError extends Error {
  override readonly name = 'RouteError'
}

/**
 * Stops start-up when two routes are equally specific and match the same URLs (see
 * `route-conflicts.ts`): the route files' routes, and those of controllers with Nest's own
 * `@Get()`-style decorators. (Controllers of Nest modules in `createApp({ imports })` are ordered
 * the same way, but not checked.)
 */
export function checkAllRouteConflicts(
  routes: readonly RouteDefinition[],
  controllers: Iterable<ControllerClass>,
) {
  const entries: RouteForConflicts[] = routes.map((route) => ({
    method: route.method,
    path: route.path,
    where: `${route.controller.name}.${route.action}, routes/${route.file ?? 'api'}.ts`,
  }))
  for (const controller of new Set(controllers)) {
    if (!hasNestControllerDecorator(controller) || decoratedByMarg.has(controller)) continue
    entries.push(...nestDecoratedRoutes(controller))
  }
  try {
    checkRouteConflicts(entries)
  } catch (error) {
    throw new RouteError((error as Error).message)
  }
}

/** The routes of a controller with Nest's own decorators (`@Controller('x')`, `@Get(':id')`). */
function nestDecoratedRoutes(controller: ControllerClass): RouteForConflicts[] {
  const list = (value: unknown) =>
    Array.isArray(value)
      ? value.length === 0
        ? ['/']
        : value.map(String)
      : [typeof value === 'string' ? value : '/']
  const entries: RouteForConflicts[] = []
  for (const prefix of list(Reflect.getMetadata(PATH_METADATA, controller))) {
    for (
      let prototype: object | null = controller.prototype;
      prototype !== null && prototype !== Object.prototype;
      prototype = Object.getPrototypeOf(prototype)
    ) {
      for (const name of Object.getOwnPropertyNames(prototype)) {
        const handler = Object.getOwnPropertyDescriptor(prototype, name)?.value
        if (name === 'constructor' || typeof handler !== 'function') continue
        const method: unknown = Reflect.getMetadata(METHOD_METADATA, handler)
        if (typeof method !== 'number') continue
        for (const path of list(Reflect.getMetadata(PATH_METADATA, handler))) {
          entries.push({
            method: RequestMethod[method] ?? String(method),
            path: `/${[prefix, path]
              .flatMap((part) => part.split('/'))
              .filter(Boolean)
              .join('/')}`,
            where: `${controller.name}.${name}, @${RequestMethod[method] ?? ''}()`,
          })
        }
      }
    }
  }
  return entries
}

/** True for the wrappers Marg gives a controller for an inherited routed method. */
export function isMargWrapper(method: unknown): boolean {
  return typeof method === 'function' && wrappedMethods.has(method)
}

/**
 * The controller's own copy of a routed method. Nest keeps a route's path on the method itself,
 * so two controllers that inherit one method (from a `BaseResourceController`) would share its
 * routes. An inherited method gets its own small wrapper, with the base method's Nest data (like
 * `@HttpCode()`); its parameters are still read from the base class.
 */
function ownMethod(controller: ControllerClass, action: string): PropertyDescriptor {
  const prototype = controller.prototype as Record<string, unknown>
  const found = findMethod(controller, action)
  if (Object.hasOwn(prototype, action)) return found
  const inherited = found.value as (...args: unknown[]) => unknown
  const wrapper = {
    [action](this: unknown, ...args: unknown[]) {
      return inherited.apply(this, args)
    },
  }[action] as (...args: unknown[]) => unknown
  for (const key of Reflect.getOwnMetadataKeys(inherited)) {
    Reflect.defineMetadata(key, Reflect.getOwnMetadata(key, inherited), wrapper)
  }
  wrappedMethods.set(wrapper, inherited)
  const descriptor = { ...found, value: wrapper }
  Object.defineProperty(prototype, action, descriptor)
  return descriptor
}

/**
 * Checks each `@Param('x')` of the routed methods against their route paths: a name a path does
 * not have would silently be `undefined`.
 */
function checkParameterNames(routes: readonly RouteDefinition[]) {
  const problems: string[] = []
  for (const [controller, controllerRoutes] of groupBy(routes, (route) => route.controller)) {
    for (const [action, actionRoutes] of groupBy(controllerRoutes, (route) => route.action)) {
      const args: Record<string, { data?: unknown }> =
        Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, action) ?? {}
      const names = Object.entries(args)
        .filter(([key]) => Number(key.split(':')[0]) === RouteParamtypes.PARAM)
        .map(([, value]) => value.data)
        .filter((data): data is string => typeof data === 'string')
      for (const name of new Set(names)) {
        for (const route of actionRoutes) {
          const { parameters, optional } = pathParameters(route.path)
          const has = [...parameters, ...optional]
          if (has.includes(name)) continue
          problems.push(
            `${controller.name}.${action}() reads @Param('${name}'), but its route ${route.method} ` +
              `${route.path} has no :${name}. ` +
              (has.length === 0
                ? `It has no parameters. Remove the @Param(), or add :${name} to the path.`
                : `It has: ${has.join(', ')}. Use @Param('${has.at(-1)}'), or rename the route parameter.`),
          )
        }
      }
    }
  }
  if (problems.length > 0) throw new RouteError([...new Set(problems)].join('\n'))
}

function findMethod(controller: ControllerClass, action: string) {
  for (
    let prototype: object | null = controller.prototype;
    prototype !== null && prototype !== Object.prototype;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, action)
    if (descriptor !== undefined && typeof descriptor.value === 'function') return descriptor
  }
  throw new Error(
    `A route file points to ${controller.name}.${action}(), but there is no such method.`,
  )
}

function groupBy<Item, Key>(items: readonly Item[], keyOf: (item: Item) => Key) {
  const groups = new Map<Key, Item[]>()
  for (const item of items) {
    const key = keyOf(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}
