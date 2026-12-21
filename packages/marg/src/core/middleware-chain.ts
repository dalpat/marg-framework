/**
 * Runs route middleware as one global Nest interceptor. Nest runs guards first (Marg's own sets
 * `request.user`, so `Auth.user()` works in middleware), then interceptors, then pipes (request
 * classes are validated there), then the controller. So middleware runs after Nest's guards and
 * before validation; Nest's own interceptors run inside it. Route model binding runs in the
 * list too: right after the last `auth`, `guest` or Throttle (first when there is none). @internal
 */
import type { CallHandler, CanActivate, ExecutionContext, NestInterceptor } from '@nestjs/common'
import {
  GUARDS_METADATA,
  REDIRECT_METADATA,
  RENDER_METADATA,
  RESPONSE_PASSTHROUGH_METADATA,
  ROUTE_ARGS_METADATA,
  SSE_METADATA,
} from '@nestjs/common/constants.js'
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum.js'
import type { ApplicationConfig, HttpAdapterHost } from '@nestjs/core'
import { from, isObservable, lastValueFrom, map, mergeMap, NEVER, of } from 'rxjs'
import { AuthenticateRequests, RequireAuthentication, RequireGuest } from '../auth/request-auth.js'
import {
  describeMiddleware,
  type Middleware,
  type MiddlewareClass,
  type MiddlewareUse,
  type Request,
  Response,
  type RouteMiddleware,
} from '../http/middleware.js'
import type { Throttle } from '../http/throttle.js'
import {
  bindingPosition,
  bindModels,
  prepareBinding,
  type RouteBindings,
  routeBindingsFor,
} from './route-bindings.js'

/** Where a controller method keeps its middleware (from the route files). */
const middlewareKey = 'marg:middleware'

/** The built-in middleware, by name. */
const builtIns: Record<RouteMiddleware, Middleware> = {
  auth: new RequireAuthentication() as Middleware,
  guest: new RequireGuest() as Middleware,
}

/** Sets the middleware of a controller method (its groups', then its own). */
export function setMethodMiddleware(method: object, uses: readonly MiddlewareUse[]) {
  Reflect.defineMetadata(middlewareKey, uses, method)
}

/** The middleware of a controller method (empty for Nest's own `@Get()` methods). */
export function methodMiddleware(method: object): readonly MiddlewareUse[] {
  return Reflect.getMetadata(middlewareKey, method) ?? []
}

/** Express's response, as the chain uses it. */
interface HttpResponse {
  statusCode: number
  readonly headersSent: boolean
  setHeader(name: string, value: string): unknown
}

const ignore = () => {}

/**
 * The global interceptor: `global` middleware for every controller method, then the method's own
 * list (the route file's group, `Route.group()`'s, the route's), each in the order written.
 */
export class RunMiddleware implements NestInterceptor {
  constructor(
    private readonly global: readonly MiddlewareUse[],
    /**
     * The app's middleware classes, made by Nest (so constructor injection works), and the
     * runner of each Throttle value.
     */
    private readonly instances: ReadonlyMap<MiddlewareClass | Throttle, Middleware>,
    /** Nest's HTTP adapter: it sends an early answer when Nest itself won't. */
    private readonly adapter: HttpAdapterHost,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    if (context.getType() !== 'http') return next.handle()
    const handler = context.getHandler()
    const reply = context.switchToHttp().getResponse<HttpResponse>()
    const request = context.switchToHttp().getRequest<Request>()
    const chain = [...this.global, ...methodMiddleware(handler)]
    const bindings: RouteBindings | undefined = routeBindingsFor(handler, request)
    if (bindings !== undefined) prepareBinding(request, bindings)
    // A controller may return `response(…)` too, with or without middleware.
    if (chain.length === 0) {
      const handle = () =>
        next
          .handle()
          .pipe(map((value) => (value instanceof Response ? applyResponse(value, reply) : value)))
      if (bindings === undefined) return handle()
      return from(bindModels(request, bindings)).pipe(mergeMap(handle))
    }
    // The models load here in the list: after `auth`, `guest` and Throttle.
    const bindAt = bindings === undefined ? -1 : bindingPosition(chain)
    const stream = Reflect.getMetadata(SSE_METADATA, handler) === true
    let controllerRan = false

    const runController = async () => {
      controllerRan = true
      const result = next.handle()
      // Server-sent events: the stream goes on after the controller returns.
      if (stream) return new Response(result, reply.statusCode)
      const value = await lastValueFrom(result, { defaultValue: undefined })
      return value instanceof Response ? value : new Response(value, reply.statusCode)
    }

    const run = async (index: number): Promise<Response> => {
      if (index === bindAt && bindings !== undefined) await bindModels(request, bindings)
      const use = chain[index]
      if (use === undefined) return runController()
      const middleware =
        typeof use.middleware === 'string'
          ? builtIns[use.middleware]
          : (this.instances.get(use.middleware) as Middleware)
      const name = describeMiddleware(use)
      let rest: Promise<Response> | undefined
      const goOn = () => {
        if (rest !== undefined) {
          return Promise.reject(new Error(`${name}: handle() called next() twice. Call it once.`))
        }
        rest = run(index + 1)
        // Never an unhandled rejection (that stops Node), also when handle() forgets to wait
        // for next(). Whoever awaits it still gets the error.
        rest.catch(ignore)
        return rest
      }
      let result: unknown
      try {
        result = await middleware.handle(request, goOn, ...(use.parameters as never[]))
      } finally {
        // No controller work is left running when the answer goes out.
        await rest?.catch(ignore)
      }
      if (result instanceof Response) return result
      if (result === undefined) {
        throw new Error(
          `${name}: handle() returned nothing. Return the response: \`return next()\` to go on, ` +
            'or `return response(…)` (from marg/http) to answer without the controller.',
        )
      }
      return new Response(result, reply.statusCode)
    }

    return from(run(0)).pipe(
      mergeMap((response) => {
        if (controllerRan || nestSendsEarlyAnswers(context)) {
          return emit(applyResponse(response, reply))
        }
        // An early answer on a route where Nest won't send what the interceptor gives
        // (`@Res()`, `@Redirect()`, `@Render()`): Marg sends it, once.
        if (!reply.headersSent) {
          applyResponse(response, reply)
          this.adapter.httpAdapter.reply(reply, response.body, response.status)
        }
        // Nest sends nothing for `@Res()`; for a redirect or a template, it must not run at all.
        return usesResponseObject(context) ? of(undefined) : NEVER
      }),
    )
  }
}

/** Sets a response's status and headers on Express's response; gives its body. */
function applyResponse(response: Response, reply: HttpResponse) {
  if (!reply.headersSent) {
    reply.statusCode = response.status
    for (const [name, value] of Object.entries(response.headers)) reply.setHeader(name, value)
  }
  return response.body
}

function emit(body: unknown) {
  return isObservable(body) ? body : of(body)
}

/** False when Nest ignores what the interceptor gives: `@Res()`, `@Redirect()`, `@Render()`. */
function nestSendsEarlyAnswers(context: ExecutionContext) {
  const handler = context.getHandler()
  if (Reflect.getMetadata(REDIRECT_METADATA, handler) !== undefined) return false
  if (Reflect.getMetadata(RENDER_METADATA, handler) !== undefined) return false
  return !usesResponseObject(context)
}

/** The method takes `@Res()` or `@Next()` without `passthrough`: it answers itself (Nest's rule). */
function usesResponseObject(context: ExecutionContext) {
  const type = context.getClass()
  const method = context.getHandler().name
  const args: Record<string, unknown> = Reflect.getMetadata(ROUTE_ARGS_METADATA, type, method) ?? {}
  const answersItself = Object.keys(args).some((key) => {
    const paramtype = Number(key.split(':')[0])
    return paramtype === RouteParamtypes.RESPONSE || paramtype === RouteParamtypes.NEXT
  })
  return answersItself && Reflect.getMetadata(RESPONSE_PASSTHROUGH_METADATA, type, method) !== true
}

/**
 * A global guard, right after Marg's login check: when a route with `auth` or `guest` also has
 * Nest guards (`@UseGuards()`, or the app's own APP_GUARDs), those guards run before any
 * interceptor. So the route's `auth`/`guest` check also runs here, before them: a guard that reads
 * `request.user` never sees a guest it did not expect. Routes without Nest guards keep the
 * ordered chain alone (the check then runs once, where it is written).
 */
export class CheckAuthBeforeGuards implements CanActivate {
  constructor(private readonly config: ApplicationConfig) {}

  async canActivate(context: ExecutionContext) {
    if (context.getType() !== 'http') return true
    const handler = context.getHandler()
    const checks = methodMiddleware(handler).flatMap((use) =>
      typeof use.middleware === 'string' ? [use.middleware] : [],
    )
    if (checks.length === 0 || !this.hasOtherGuards(context)) return true
    const request = context.switchToHttp().getRequest<Request>()
    const ok = () => Promise.resolve(new Response())
    for (const check of checks) await builtIns[check].handle(request, ok)
    return true
  }

  private hasOtherGuards(context: ExecutionContext) {
    const own = [
      ...(Reflect.getMetadata(GUARDS_METADATA, context.getClass()) ?? []),
      ...(Reflect.getMetadata(GUARDS_METADATA, context.getHandler()) ?? []),
    ]
    if (own.length > 0) return true
    // Request-scoped guards are kept as Nest's wrappers; Marg's own two are never request-scoped.
    return (
      this.config.getGlobalRequestGuards().length > 0 ||
      this.config
        .getGlobalGuards()
        .some(
          (guard) =>
            !(guard instanceof AuthenticateRequests) && !(guard instanceof CheckAuthBeforeGuards),
        )
    )
  }
}
