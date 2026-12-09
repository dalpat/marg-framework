/** marg/http: Routing, controllers, middleware, requests and API resources. */
import 'reflect-metadata'

export { Controller } from './controller.js'
export type {
  ControllerAction,
  ControllerClass,
  ControllerMethod,
  HttpMethod,
  RouteDefinition,
  RouteGroupOptions,
} from './route.js'
export { Route } from './route.js'
