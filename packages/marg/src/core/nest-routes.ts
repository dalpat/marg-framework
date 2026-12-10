import {
  type CanActivate,
  Delete,
  Get,
  Controller as NestController,
  Patch,
  Post,
  Put,
} from '@nestjs/common'
import { CONTROLLER_WATERMARK, GUARDS_METADATA } from '@nestjs/common/constants.js'
import { RequireAuthentication, RequireGuest } from '../auth/request-auth.js'
import type {
  ControllerClass,
  HttpMethod,
  RouteDefinition,
  RouteMiddleware,
} from '../http/route.js'

/** Nest's own method decorators, one per HTTP method. */
const nestMethodDecorators = {
  GET: Get,
  POST: Post,
  PUT: Put,
  PATCH: Patch,
  DELETE: Delete,
} satisfies Record<HttpMethod, (path: string[]) => MethodDecorator>

/** Each route middleware is a Nest guard. */
const middlewareGuards: Record<RouteMiddleware, CanActivate> = {
  auth: new RequireAuthentication(),
  guest: new RequireGuest(),
}

/** The guards a method had before Marg added route middleware (its own `@UseGuards()`). */
const ownGuards = new WeakMap<object, unknown[]>()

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
 * interceptors and exception filters keep working.
 */
export function applyRoutesToControllers(routes: readonly RouteDefinition[]) {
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
      useMiddleware(controller, action, descriptor, actionRoutes)
    }
  }
}

/**
 * Route middleware becomes Nest guards on the method (before the method's own `@UseGuards()`), as
 * if the method had `@UseGuards(…)` written. Starting again (tests) sets them again, not twice.
 */
function useMiddleware(
  controller: ControllerClass,
  action: string,
  descriptor: PropertyDescriptor,
  routes: readonly RouteDefinition[],
) {
  const names = (route: RouteDefinition) => [...new Set(route.middleware)].join(', ')
  const first = routes[0] as RouteDefinition
  const different = routes.find((route) => names(route) !== names(first))
  if (different !== undefined) {
    throw new Error(
      `${controller.name}.${action}() is used by routes with different middleware ` +
        `(${first.path}: [${names(first)}], ${different.path}: [${names(different)}]). ` +
        'Give each its own controller method.',
    )
  }
  const method = descriptor.value as object
  if (!ownGuards.has(method)) {
    ownGuards.set(method, [...(Reflect.getMetadata(GUARDS_METADATA, method) ?? [])])
  }
  const guards = [...new Set(first.middleware)].map((name) => middlewareGuards[name])
  Reflect.defineMetadata(GUARDS_METADATA, [...guards, ...(ownGuards.get(method) ?? [])], method)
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
