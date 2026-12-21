import type { ColumnOf } from '../orm/types.js'
import { type CheckedMiddleware, type MiddlewareEntry, toMiddlewareUses } from './middleware.js'
import {
  type ApiResourceMethod,
  editDistance,
  parseResourcePath,
  type ResourceKind,
  type ResourceMethod,
  resourceKinds,
  resourceMethods,
  resourceRoutes,
} from './resource.js'
import { pathParameters, type RouteModelName, type RouteModels } from './route-url.js'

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
  /** Its name, for `route('posts.show', { post: 1 })`: from `.name()`, groups and resources. */
  readonly name?: string
  /** The resource that made it (`Route.apiResource('/posts')`), for error messages. */
  readonly resource?: string
  /** `.bindBy({ post: 'slug' })`: the column to look a parameter's model up by. */
  readonly bindBy?: Readonly<Record<string, string>>
  /** `false` after `.withoutScopedBindings()`: a nested model need not belong to its parent. */
  readonly scopeBindings?: boolean
}

/**
 * `.bindBy({ post: 'slug' })`: per route parameter, a column of the model it binds. The names and
 * columns come from `routes/types.ts` (`marg route:types`).
 */
export type RouteBindBy = {
  readonly [Name in RouteModelName]?: ColumnOf<RouteModels[Name]>
}

export interface RouteGroupOptions<
  TMiddleware extends readonly unknown[] = readonly MiddlewareEntry[],
> {
  /** Put this in front of every path in the group, for example `'/admin'`. */
  readonly prefix?: string
  /** Put this in front of every route name in the group, exactly as written: `'admin.'`. */
  readonly name?: string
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

  /**
   * Names the route, for `route('posts.show', { post: 1 })`. A group's `name` goes in front.
   *
   * ```ts
   * Route.get('/posts/:post', [PostController, 'show']).name('posts.show')
   * ```
   */
  name(name: string): PendingRoute

  /**
   * Looks the models up by another column on this route: `.bindBy({ post: 'slug' })` for
   * `show(post: Post)` on `/posts/:post`. Without it, a model's `static routeKey` (`id`).
   */
  bindBy(columns: RouteBindBy): PendingRoute

  /**
   * On a nested route (`/posts/:post/comments/:comment`), Marg checks that the comment belongs
   * to the post (404 if not). This turns that check off for this route.
   */
  withoutScopedBindings(): PendingRoute
}

/** The last segment of a path: `'/admin/posts.comments'` → `'posts.comments'`. */
type LastSegment<TPath extends string> = TPath extends `${string}/${infer Rest}`
  ? LastSegment<Rest>
  : TPath

/** The parts of a resource name: `'posts.comments'` → `'posts' | 'comments'`. */
type NameParts<TName extends string> = TName extends `${infer First}.${infer Rest}`
  ? First | NameParts<Rest>
  : TName

/** The resources in a resource path, the keys of `.parameters()`: `'posts' | 'comments'`. */
export type ResourceSegment<TPath extends string> = NameParts<LastSegment<TPath>>

/** The standard methods (of `TAllowed`) that the controller has. */
export type ResourceMethodOf<
  TController extends ControllerClass,
  TAllowed extends ResourceMethod,
> = Extract<ControllerMethod<TController>, TAllowed>

/** What `Route.resource()` and `Route.apiResource()` give: change the routes they make. */
export interface PendingResource<TMethod extends string, TSegment extends string> {
  /** Only these methods' routes: `.only(['index', 'show'])`. */
  only(methods: readonly NoInfer<TMethod>[]): PendingResource<TMethod, TSegment>
  /** All but these methods' routes: `.except(['destroy'])`. */
  except(methods: readonly NoInfer<TMethod>[]): PendingResource<TMethod, TSegment>
  /** Middleware for every route of the resource, as for one route. */
  middleware<const TMiddleware extends readonly unknown[]>(
    ...middleware: NoInfer<CheckedMiddleware<TMiddleware>> & TMiddleware
  ): PendingResource<TMethod, TSegment>
  /**
   * A nested resource's show, edit, update and destroy routes leave out the parent:
   * `/comments/:comment` (named `comments.show`) instead of `/posts/:post/comments/:comment`.
   */
  shallow(): PendingResource<TMethod, TSegment>
  /** Renames route parameters, per resource: `.parameters({ posts: 'article' })`. */
  parameters(
    names: {
      readonly [Segment in TSegment]?: string
    },
  ): PendingResource<TMethod, TSegment>
  /** Looks the models up by another column on every route: `.bindBy({ post: 'slug' })`. */
  bindBy(columns: RouteBindBy): PendingResource<TMethod, TSegment>
  /** Turns off the check that a nested model belongs to its parent (see `PendingRoute`). */
  withoutScopedBindings(): PendingResource<TMethod, TSegment>
}

/** What a group adds to the routes inside it. */
interface Group {
  readonly prefix?: string
  readonly name?: string
  readonly middleware?: readonly MiddlewareEntry[]
}

/** A route, or a resource (its routes are made when the route file is done). */
type CollectedRoute = RouteDefinition | (() => readonly RouteDefinition[])

/**
 * Routes being collected while Marg loads a route file: routes, and resources (made when the
 * file is done, after `.only()` and the rest). `undefined` when no route file is loading.
 */
let collectedRoutes: CollectedRoute[] | undefined
const groups: Group[] = []

/** What the groups around a route add to it, now. */
function fromGroups() {
  return {
    prefix: joinPaths(...groups.map((group) => group.prefix ?? '')),
    name: groups.map((group) => group.name ?? '').join(''),
    middleware: groups.flatMap((group) => group.middleware ?? []),
  }
}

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
  checkPath(`Route.${method.toLowerCase()}`, path)
  const [controller, actionName] = action
  const group = fromGroups()
  const call = `Route.${method.toLowerCase()}('${path}')`
  const route: { -readonly [Key in keyof RouteDefinition]: RouteDefinition[Key] } = {
    method,
    path: joinPaths(group.prefix, path),
    controller,
    action: actionName,
    middleware: group.middleware,
  }
  collectedRoutes.push(route)
  const pending: PendingRoute = {
    middleware(...entries: readonly unknown[]) {
      checkMiddleware(entries)
      route.middleware = [...route.middleware, ...(entries as readonly MiddlewareEntry[])]
      return pending
    },
    name(name: string) {
      if (typeof name !== 'string' || name === '') {
        throw new Error(
          `Route.${method.toLowerCase()}('${path}').name('${String(name)}'): a route name can't be empty.`,
        )
      }
      route.name = `${group.name}${name}`
      return pending
    },
    bindBy(columns: RouteBindBy) {
      const has = Object.values(pathParameters(route.path)).flat()
      route.bindBy = checkedBindBy(call, columns, has)
      return pending
    },
    withoutScopedBindings() {
      route.scopeBindings = false
      return pending
    },
  }
  return pending
}

/** Checks `.bindBy()`: parameter names the path has, each with a column name. */
function checkedBindBy(call: string, columns: unknown, parameters: readonly string[]) {
  if (typeof columns !== 'object' || columns === null || Array.isArray(columns)) {
    throw new Error(`${call}.bindBy() takes an object, like .bindBy({ post: 'slug' }).`)
  }
  const checked: Record<string, string> = {}
  for (const [parameter, column] of Object.entries(columns)) {
    if (!parameters.includes(parameter)) {
      throw new Error(
        `${call}.bindBy(): the path has no :${parameter}. ` +
          (parameters.length === 0 ? 'It has no parameters.' : `It has: ${parameters.join(', ')}.`),
      )
    }
    if (typeof column !== 'string' || !/^[A-Za-z_$][\w$]*$/.test(column)) {
      throw new Error(
        `${call}.bindBy(): ${JSON.stringify(column)} for :${parameter} is not a column name. ` +
          "Give a column of the model, like .bindBy({ post: 'slug' }).",
      )
    }
    checked[parameter] = column
  }
  return checked
}

/**
 * Refuses path forms Express 5 does not take: `:year?` (an optional parameter is `{/:year}`).
 */
function checkPath(call: string, path: string) {
  // Laravel's `{name}` is a plain part of the path in Express: it would only match `/name`.
  const braces = /\{([A-Za-z_$][\w$]*)\??\}/.exec(path)
  if (braces !== null) {
    const fixed = path
      .replace(/\/\{([A-Za-z_$][\w$]*)\?\}/g, '{/:$1}')
      .replace(/\{([A-Za-z_$][\w$]*)\}/g, ':$1')
    throw new Error(
      `${call}('${path}'): write :${braces[1]}, not {${braces[1]}}: ${call}('${fixed}', …).` +
        (fixed.includes('{/:') ? ' An optional part is {/:name}.' : ''),
    )
  }
  const optional = /([:*])([A-Za-z_$][\w$]*)\?/.exec(path)
  if (optional !== null) {
    const fixed = path.replace(/\/?([:*][A-Za-z_$][\w$]*)\?/g, '{/$1}')
    throw new Error(
      `${call}('${path}'): write an optional parameter as {/${optional[1]}${optional[2]}}: ` +
        `${call}('${fixed}', …). route() leaves the part out without the parameter.`,
    )
  }
}

/** The method names of a class and its parents. */
function methodNames(controller: ControllerClass) {
  const names = new Set<string>()
  for (
    let prototype: object | null = controller.prototype;
    prototype !== null && prototype !== Object.prototype;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    for (const name of Object.getOwnPropertyNames(prototype)) {
      if (
        name !== 'constructor' &&
        typeof Object.getOwnPropertyDescriptor(prototype, name)?.value === 'function'
      ) {
        names.add(name)
      }
    }
  }
  return [...names]
}

/** `Route.resource()` and `Route.apiResource()`: routes for the standard methods the controller has. */
function addResource(kind: ResourceKind, path: string, controller: ControllerClass) {
  const call = `Route.${kind}('${path}'`
  if (collectedRoutes === undefined) {
    throw new Error(
      `${call}) was called outside a route file. ` +
        'Define routes in routes/api.ts or routes/web.ts. Marg loads those files when the app starts.',
    )
  }
  const resource = parseResourcePath(path, `${call})`)
  const group = fromGroups()
  const has = (method: ResourceMethod) =>
    typeof (controller.prototype as Record<string, unknown>)[method] === 'function'
  const available: readonly ResourceMethod[] = resourceKinds[kind].filter(has)
  // A method named almost like a missing one is a typo (`destory`): it would get no route.
  for (const missing of resourceKinds[kind].filter((method) => !has(method))) {
    const typo = methodNames(controller).find(
      (name) =>
        !(resourceMethods as readonly string[]).includes(name) &&
        editDistance(name.toLowerCase(), missing) <= (missing.length > 5 ? 2 : 1),
    )
    if (typo !== undefined) {
      throw new Error(
        `${call}, ${controller.name}): ${controller.name} has ${typo}(). Did you mean ${missing}()? ` +
          `Only the standard methods (${resourceKinds[kind].join(', ')}) get a route.`,
      )
    }
  }
  if (available.length === 0) {
    throw new Error(
      `${call}, ${controller.name}): ${controller.name} has none of the methods ` +
        `${resourceKinds[kind].join(', ')}, so this makes no routes. Add them (\`marg make:controller ` +
        `${controller.name} --${kind === 'resource' ? 'resource' : 'api'}\` writes them), or use Route.get() and the others.`,
    )
  }
  let methods = available
  let middleware: readonly MiddlewareEntry[] = []
  const shape = { shallow: false, parameters: {} as Record<string, string> }
  const binding: { bindBy?: Record<string, string>; scopeBindings?: boolean } = {}

  const checked = (step: string, list: readonly unknown[]) => {
    if (!Array.isArray(list)) {
      throw new Error(
        `${call}, ${controller.name}).${step}() takes a list, like ['index', 'show'].`,
      )
    }
    for (const method of list) {
      if (!available.includes(method as ResourceMethod)) {
        throw new Error(
          `${call}, ${controller.name}).${step}(): '${String(method)}' is not one of its methods. ` +
            `Use: ${available.join(', ')}.`,
        )
      }
    }
    return list as readonly ResourceMethod[]
  }

  collectedRoutes.push(() => {
    const routes = resourceRoutes(resource, methods, shape)
    if (binding.bindBy !== undefined) {
      // Checked now, after .parameters() renamed them.
      const all = routes.flatMap((route) =>
        Object.values(pathParameters(joinPaths(group.prefix, route.path))).flat(),
      )
      checkedBindBy(`${call}, ${controller.name})`, binding.bindBy, [...new Set(all)])
    }
    return routes.map((route) => ({
      method: route.method,
      path: joinPaths(group.prefix, route.path),
      controller,
      action: route.action,
      middleware: [...group.middleware, ...middleware],
      name: `${group.name}${route.name}`,
      resource: `${call})`,
      ...(binding.bindBy === undefined ? {} : { bindBy: binding.bindBy }),
      ...(binding.scopeBindings === undefined ? {} : { scopeBindings: binding.scopeBindings }),
    }))
  })

  const pending: PendingResource<string, string> = {
    only(list) {
      const only = checked('only', list)
      methods = available.filter((method) => only.includes(method))
      return pending
    },
    except(list) {
      const except = checked('except', list)
      methods = methods.filter((method) => !except.includes(method))
      return pending
    },
    middleware(...entries: readonly unknown[]) {
      checkMiddleware(entries)
      middleware = [...middleware, ...(entries as readonly MiddlewareEntry[])]
      return pending
    },
    shallow() {
      shape.shallow = true
      return pending
    },
    parameters(names) {
      for (const [segment, name] of Object.entries(names)) {
        if (!resource.segments.includes(segment)) {
          throw new Error(
            `${call}, ${controller.name}).parameters(): '${segment}' is not a part of '${resource.name}'. ` +
              `Use: ${resource.segments.join(', ')}.`,
          )
        }
        if (typeof name !== 'string' || !/^[A-Za-z_$][\w$]*$/.test(name)) {
          throw new Error(
            `${call}, ${controller.name}).parameters(): ${JSON.stringify(name)} can't be a parameter ` +
              'name. Use letters, digits and _, like post_id.',
          )
        }
        shape.parameters[segment] = name
      }
      return pending
    },
    bindBy(columns: RouteBindBy) {
      if (typeof columns !== 'object' || columns === null || Array.isArray(columns)) {
        throw new Error(
          `${call}, ${controller.name}).bindBy() takes an object, like .bindBy({ post: 'slug' }).`,
        )
      }
      binding.bindBy = { ...(columns as Record<string, string>) }
      return pending
    },
    withoutScopedBindings() {
      binding.scopeBindings = false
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
 * Route.get('/user', [UserController, 'show']).middleware('auth').name('user')
 * Route.get('/admin', [AdminController, 'index']).middleware([EnsureRole, 'admin'])
 *
 * Route.apiResource('/photos', PhotoController) // index, store, show, update, destroy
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

  /**
   * The seven routes of a resource controller, for the standard methods it has: index, create,
   * store, show, edit, update (PUT and PATCH) and destroy. Named `posts.index` and so on.
   *
   * ```ts
   * Route.resource('/posts', PostController)
   * Route.resource('/posts.comments', CommentController).shallow() // nested
   * ```
   */
  resource<const TPath extends string, TController extends ControllerClass>(
    path: TPath,
    controller: TController,
  ): PendingResource<ResourceMethodOf<TController, ResourceMethod>, ResourceSegment<TPath>> {
    return addResource('resource', path, controller)
  },

  /**
   * Like `Route.resource()`, without `create` and `edit` (they show HTML forms): five routes for
   * an API.
   *
   * ```ts
   * Route.apiResource('/posts', PostController).except(['destroy'])
   * ```
   */
  apiResource<const TPath extends string, TController extends ControllerClass>(
    path: TPath,
    controller: TController,
  ): PendingResource<ResourceMethodOf<TController, ApiResourceMethod>, ResourceSegment<TPath>> {
    return addResource('apiResource', path, controller)
  },

  /** Share a path prefix, a name prefix and middleware between the routes defined inside `routes`. */
  group<const TMiddleware extends readonly unknown[] = []>(
    options: RouteGroupOptions<TMiddleware>,
    routes: () => void,
  ) {
    checkMiddleware(options.middleware ?? [])
    if (options.name !== undefined && typeof options.name !== 'string') {
      throw new Error(`Route.group(): name must be text, like 'admin.'.`)
    }
    groups.push(options as Group)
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
  const collected: CollectedRoute[] = []
  collectedRoutes = collected
  groups.length = 0
  try {
    await loadRouteFile()
  } finally {
    collectedRoutes = undefined
  }
  return collected.flatMap((entry) => (typeof entry === 'function' ? entry() : [entry]))
}

/** Joins URL path parts: `joinPaths('/api', 'posts/', ':post')` is `'/api/posts/:post'`. */
export function joinPaths(...parts: string[]) {
  const segments = parts.flatMap((part) => part.split('/')).filter((segment) => segment !== '')
  return `/${segments.join('/')}`
}
