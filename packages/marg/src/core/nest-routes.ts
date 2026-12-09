import { Delete, Get, Controller as NestController, Patch, Post, Put } from '@nestjs/common'
import { CONTROLLER_WATERMARK } from '@nestjs/common/constants.js'
import type { ControllerClass, HttpMethod, RouteDefinition } from '../http/route.js'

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
    }
  }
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
