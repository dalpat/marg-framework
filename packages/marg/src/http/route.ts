import { type CheckedMiddleware, type MiddlewareEntry, toMiddlewareUses } from './middleware.js'

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** A class whose instances handle requests. Nest creates the instance and injects its needs. */
export type ControllerClass = new (...args: never[]) => object

/** The names of the methods on a controller class: `'index' | 'show' | …`. */
export type ControllerMethod<TController extends ControllerClass> = {
  [Name in keyof InstanceType<TController>]: InstanceType<TController>[Name] extends (
    ...args: never[]
  ) => unknown
    ? Name
    : never
}[keyof InstanceType<TController>] &
  string

/** A controller and one of its methods: `[PostController, 'index']`. A typo in the name is a type error. */
export type ControllerAction<TController extends ControllerClass> = readonly [
  controller: TController,
  method: ControllerMethod<TController>,
]

/** One route, as written in a route file. */
export interface RouteDefinition {
  readonly method: HttpMethod
  readonly path: string
  readonly controller: ControllerClass
  readonly action: string
  /** The route's middleware, from its groups first, then its own `.middleware(…)`. */
  readonly middleware: readonly MiddlewareEntry[]
  /** The route file it comes from (`api` or `web`), for the group middleware of `createApp()`. */
  readonly file?: 'api' | 'web'
}

export interface RouteGroupOptions<
  TMiddleware extends readonly unknown[] = readonly MiddlewareEntry[],
> {
  /** Put this in front of every path in the group, for example `'/admin'`. */
  readonly prefix?: string
  /** Middleware for every route in the group, for example `['auth', EnsureSubscribed]`. */
  readonly middleware?: NoInfer<CheckedMiddleware<TMiddleware>> & TMiddleware
}

/** What `Route.get()` (and the others) give: add middleware to that one route. */
export interface PendingRoute {
  /**
   * Middleware for this route, run in the order written: a built-in name (`'auth'`), a class
   * (`EnsureSubscribed`), or a class and its parameters (`[EnsureRole, 'admin']`).
   *
   * ```ts
   * Route.get('/reports', [ReportController, 'index']).middleware('auth', EnsureSubscribed)
   * ```
   */
  middleware<const TMiddleware extends readonly unknown[]>(
    ...middleware: NoInfer<CheckedMiddleware<TMiddleware>> & TMiddleware
  ): PendingRoute
}

/** Routes being collected while Marg loads a route file. `undefined` when no route file is loading. */
let collectedRoutes: RouteDefinition[] | undefined
const groups: { readonly prefix?: string; readonly middleware?: readonly MiddlewareEntry[] }[] = []

/** Checks middleware entries when the route file loads (TypeScript checks them before). */
function checkMiddleware(entries: readonly unknown[]) {
  toMiddlewareUses(entries, 'A route file')
}

function addRoute(
  method: HttpMethod,
  path: string,
  action: ControllerAction<ControllerClass>,
): PendingRoute {
  if (collectedRoutes === undefined) {
    throw new Error(
      `Route.${method.toLowerCase()}('${path}') was called outside a route file. ` +
        'Define routes in routes/api.ts or routes/web.ts. Marg loads those files when the app starts.',
    )
  }
  const [controller, name] = action
  const route: { -readonly [Key in keyof RouteDefinition]: RouteDefinition[Key] } = {
    method,
    path: joinPaths(...groups.map((group) => group.prefix ?? ''), path),
    controller,
    action: name,
    middleware: groups.flatMap((group) => group.middleware ?? []),
  }
  collectedRoutes.push(route)
  const pending: PendingRoute = {
    middleware(...entries: readonly unknown[]) {
      checkMiddleware(entries)
      route.middleware = [...route.middleware, ...(entries as readonly MiddlewareEntry[])]
      return pending
    },
  }
  return pending
}

/**
 * Route files use `Route` to connect URLs to controller methods.
 *
 * ```ts
 * // routes/api.ts (every path here starts with /api)
 * Route.get('/posts', [PostController, 'index'])
 * Route.post('/posts', [PostController, 'store'])
 *
 * Route.group({ prefix: '/admin', middleware: ['auth'] }, () => {
 *   Route.delete('/posts/:post', [AdminPostController, 'destroy'])
 * })
 *
 * Route.get('/user', [UserController, 'show']).middleware('auth')
 * Route.get('/admin', [AdminController, 'index']).middleware([EnsureRole, 'admin'])
 * ```
 */
export const Route = {
  get<TController extends ControllerClass>(
    path: string,
    action: ControllerAction<TController>,
  ): PendingRoute {
    return addRoute('GET', path, action)
  },

  post<TController extends ControllerClass>(
    path: string,
    action: ControllerAction<TController>,
  ): PendingRoute {
    return addRoute('POST', path, action)
  },

  put<TController extends ControllerClass>(
    path: string,
    action: ControllerAction<TController>,
  ): PendingRoute {
    return addRoute('PUT', path, action)
  },

  patch<TController extends ControllerClass>(
    path: string,
    action: ControllerAction<TController>,
  ): PendingRoute {
    return addRoute('PATCH', path, action)
  },

  delete<TController extends ControllerClass>(
    path: string,
    action: ControllerAction<TController>,
  ): PendingRoute {
    return addRoute('DELETE', path, action)
  },

  /** Share a path prefix and middleware between the routes defined inside `routes`. */
  group<const TMiddleware extends readonly unknown[] = []>(
    options: RouteGroupOptions<TMiddleware>,
    routes: () => void,
  ) {
    checkMiddleware(options.middleware ?? [])
    groups.push(options as { prefix?: string; middleware?: readonly MiddlewareEntry[] })
    try {
      const result: unknown = routes()
      if (result instanceof Promise) {
        throw new Error('Route.group() needs a normal function. Remove `async` from it.')
      }
    } finally {
      groups.pop()
    }
  },
} as const

/**
 * Runs `loadRouteFile` and returns every route it defined. Marg uses this when the app starts.
 * @internal
 */
export async function collectRoutes(loadRouteFile: () => Promise<unknown>) {
  if (collectedRoutes !== undefined) {
    throw new Error('Route files must be loaded one at a time.')
  }
  const routes: RouteDefinition[] = []
  collectedRoutes = routes
  groups.length = 0
  try {
    await loadRouteFile()
  } finally {
    collectedRoutes = undefined
  }
  return routes
}

/** Joins URL path parts: `joinPaths('/api', 'posts/', ':post')` is `'/api/posts/:post'`. */
export function joinPaths(...parts: string[]) {
  const segments = parts.flatMap((part) => part.split('/')).filter((segment) => segment !== '')
  return `/${segments.join('/')}`
}
