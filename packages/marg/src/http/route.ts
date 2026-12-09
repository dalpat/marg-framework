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
}

export interface RouteGroupOptions {
  /** Put this in front of every path in the group, for example `'/admin'`. */
  readonly prefix?: string
}

/** Routes being collected while Marg loads a route file. `undefined` when no route file is loading. */
let collectedRoutes: RouteDefinition[] | undefined
const groupPrefixes: string[] = []

function addRoute(method: HttpMethod, path: string, action: ControllerAction<ControllerClass>) {
  if (collectedRoutes === undefined) {
    throw new Error(
      `Route.${method.toLowerCase()}('${path}') was called outside a route file. ` +
        'Define routes in routes/api.ts or routes/web.ts. Marg loads those files when the app starts.',
    )
  }
  const [controller, name] = action
  collectedRoutes.push({
    method,
    path: joinPaths(...groupPrefixes, path),
    controller,
    action: name,
  })
}

/**
 * Route files use `Route` to connect URLs to controller methods.
 *
 * ```ts
 * // routes/api.ts (every path here starts with /api)
 * Route.get('/posts', [PostController, 'index'])
 * Route.post('/posts', [PostController, 'store'])
 *
 * Route.group({ prefix: '/admin' }, () => {
 *   Route.delete('/posts/:post', [AdminPostController, 'destroy'])
 * })
 * ```
 */
export const Route = {
  get<TController extends ControllerClass>(path: string, action: ControllerAction<TController>) {
    addRoute('GET', path, action)
  },

  post<TController extends ControllerClass>(path: string, action: ControllerAction<TController>) {
    addRoute('POST', path, action)
  },

  put<TController extends ControllerClass>(path: string, action: ControllerAction<TController>) {
    addRoute('PUT', path, action)
  },

  patch<TController extends ControllerClass>(path: string, action: ControllerAction<TController>) {
    addRoute('PATCH', path, action)
  },

  delete<TController extends ControllerClass>(path: string, action: ControllerAction<TController>) {
    addRoute('DELETE', path, action)
  },

  /** Share options (for now: a path prefix) between the routes defined inside `routes`. */
  group(options: RouteGroupOptions, routes: () => void) {
    groupPrefixes.push(options.prefix ?? '')
    try {
      const result: unknown = routes()
      if (result instanceof Promise) {
        throw new Error('Route.group() needs a normal function. Remove `async` from it.')
      }
    } finally {
      groupPrefixes.pop()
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
  groupPrefixes.length = 0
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
