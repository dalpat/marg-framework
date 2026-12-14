/** marg/http: Routing, controllers, middleware, requests and API resources. */
// First, before anything that imports Nest: a linked Marg uses the app's packages.
import '../core/app-packages.js'
import 'reflect-metadata'

export { Controller } from './controller.js'
export { TooManyRequestsException } from './exceptions.js'
export type { Authorization, FormRequestClass } from './form-request.js'
export { allowEveryone, authenticated, FormRequest } from './form-request.js'
export type {
  ControllerAction,
  ControllerClass,
  ControllerMethod,
  HttpMethod,
  PendingRoute,
  RouteDefinition,
  RouteGroupOptions,
  RouteMiddleware,
} from './route.js'
export { Route } from './route.js'
