import { Delete, Get, Controller as NestController, Patch, Post, Put } from '@nestjs/common'
import { CONTROLLER_WATERMARK } from '@nestjs/common/constants.js'
import { describeMiddleware, type MiddlewareUse, toMiddlewareUses } from '../http/middleware.js'
import type { ControllerClass, HttpMethod, RouteDefinition } from '../http/route.js'
import type { AppMiddleware } from './app.js'
import { setMethodMiddleware } from './middleware-chain.js'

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
) {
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
      if (methods.size > 1) {
        throw new Error(
          `${controller.name}.${action}() is used for more than one HTTP method (${[...methods].join(', ')}). ` +
            'Give each HTTP method its own controller method.',
        )
      }
      const descriptor = findMethod(controller, action)
      const paths = actionRoutes.map((route) => route.path)
      nestMethodDecorators[method](paths)(controller.prototype, action, descriptor)
      useMiddleware(controller, action, descriptor, actionRoutes, appMiddleware)
    }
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
        `[${names(chains[different] as MiddlewareUse[])}]). Give each its own controller method.`,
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
