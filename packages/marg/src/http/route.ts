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

/**
 * Route middleware, by name:
 * - `'auth'`: only logged-in users (a session cookie or a Bearer token); guests get 401
 *   `{ "message": "Unauthenticated." }`.
 * - `'guest'`: only guests (like Laravel's `RedirectIfAuthenticated`); a logged-in user gets 403
 *   `{ "message": "Already authenticated." }`.
 *
 * Inside, each is a Nest guard on the controller method.
 */
export type RouteMiddleware = 'auth' | 'guest'

/** The route middleware names Marg knows. @internal */
export const routeMiddlewareNames: readonly RouteMiddleware[] = ['auth', 'guest']

/** One route, as written in a route file. */
export interface RouteDefinition {
  readonly method: HttpMethod
  readonly path: string
  readonly controller: ControllerClass
  readonly action: string
  /** The route's middleware, from its groups first, then its own `.middleware(…)`. */
  readonly middleware: readonly RouteMiddleware[]
}

export interface RouteGroupOptions {
  /** Put this in front of every path in the group, for example `'/admin'`. */
  readonly prefix?: string
  /** Middleware for every route in the group, for example `['auth']`. */
  readonly middleware?: readonly RouteMiddleware[]
}

/** What `Route.get()` (and the others) give: add middleware to that one route. */
export interface PendingRoute {
  /** Middleware for this route: `Route.get('/user', [UserController, 'show']).middleware('auth')`. */
  middleware(...names: RouteMiddleware[]): PendingRoute
}

/** Routes being collected while Marg loads a route file. `undefined` when no route file is loading. */
let collectedRoutes: RouteDefinition[] | undefined
const groups: RouteGroupOptions[] = []

function checkMiddleware(names: readonly string[]) {
  for (const name of names) {
    if (!(routeMiddlewareNames as readonly string[]).includes(name)) {
      throw new Error(
        `Unknown route middleware '${name}'. Use one of: ${routeMiddlewareNames.join(', ')}.`,
      )
    }
  }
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
  const route = {
    method,
    path: joinPaths(...groups.map((group) => group.prefix ?? ''), path),
    controller,
    action: name,
    middleware: groups.flatMap((group) => group.middleware ?? []),
  }
  collectedRoutes.push(route)
  const pending: PendingRoute = {
    middleware(...names) {
      checkMiddleware(names)
      route.middleware = [...route.middleware, ...names]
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
  group(options: RouteGroupOptions, routes: () => void) {
    checkMiddleware(options.middleware ?? [])
    groups.push(options)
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
