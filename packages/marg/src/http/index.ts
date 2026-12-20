/** marg/http: Routing, controllers, middleware, requests and API resources. */
// First, before anything that imports Nest: a linked Marg uses the app's packages.
import '../core/app-packages.js'
import 'reflect-metadata'

export { Controller } from './controller.js'
export { TooManyRequestsException } from './exceptions.js'
export type { Authorization, FormRequestClass } from './form-request.js'
export { allowEveryone, authenticated, FormRequest } from './form-request.js'
export type {
  CheckedMiddleware,
  Middleware,
  MiddlewareClass,
  MiddlewareEntry,
  MiddlewareError,
  MiddlewareParameters,
  Next,
  Request,
  RouteMiddleware,
} from './middleware.js'
export { abort, Response, response } from './middleware.js'
export type { ApiResourceMethod, ResourceMethod } from './resource.js'
export type {
  ControllerAction,
  ControllerClass,
  ControllerMethod,
  HttpMethod,
  PendingResource,
  PendingRoute,
  ResourceMethodOf,
  ResourceSegment,
  RouteDefinition,
  RouteGroupOptions,
} from './route.js'
export { Route } from './route.js'
export type {
  RouteArguments,
  RouteName,
  RouteNames,
  RouteParameters,
  RouteParameterValue,
  RouteQueryValue,
  RouteUrlOptions,
} from './route-url.js'
export { route } from './route-url.js'
export type { ThrottleKey, ThrottleWindow } from './throttle.js'
export { Throttle } from './throttle.js'
