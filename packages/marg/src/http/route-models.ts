/**
 * The models route model binding loaded for a request (`show(post: Post)` on `/posts/:post`), kept
 * on the request itself, so the controller, its request class (`this.route('post')`) and
 * middleware (`routeModel(request, 'post')`) all get the same one, loaded once.
 */
import type { RouteModelName, RouteModels, UnknownRouteModel } from './route-url.js'

/** What binding knows about one request. @internal */
export interface BoundModels {
  /** The parameters the route binds, in path order: `['post', 'comment']`. */
  readonly parameters: readonly string[]
  /** `PostController.show (GET /api/posts/:post)`, for messages. */
  readonly where: string
  /** True once the models are loaded (they are, from right after `auth`, `guest` and Throttle). */
  bound: boolean
  readonly models: Map<string, object | undefined>
}

const requests = new WeakMap<object, BoundModels>()

/** Starts the binding state of a request (the middleware interceptor does). @internal */
export function startBinding(request: object, parameters: readonly string[], where: string) {
  const state: BoundModels = { parameters, where, bound: false, models: new Map() }
  requests.set(request, state)
  return state
}

/** The binding state of a request, if its route binds models. @internal */
export function bindingOf(request: object): BoundModels | undefined {
  return requests.get(request)
}

/**
 * A bound model, for Marg's parameter decorator, request classes and `routeModel()`. `who` names
 * the caller in messages: `routeModel(request, 'post')`. @internal
 */
export function boundModel(request: object, name: string, who: string): unknown {
  const state = requests.get(request)
  if (state === undefined) {
    throw new Error(
      `${who}: this route binds no models. A controller method parameter typed with a model ` +
        'and named like a route parameter binds one: `show(post: Post)` on /posts/:post.',
    )
  }
  if (!state.parameters.includes(name)) {
    throw new Error(
      `${who}: ${state.where} binds no model to :${name}. ` +
        (state.parameters.length === 0
          ? 'It binds none.'
          : `It binds: ${state.parameters.join(', ')}.`) +
        ` Take it in the controller method, like \`${name}: ${upperFirst(name)}\`, so Marg loads it.`,
    )
  }
  if (!state.bound) {
    throw new Error(
      `${who}: the models of ${state.where} are not loaded yet. Marg loads them right after the ` +
        "route's 'auth', 'guest' and Throttle middleware: list this middleware after those.",
    )
  }
  return state.models.get(name)
}

/** What `routeModel()` takes as its name: a parameter in `routes/types.ts` that binds a model. */
export type RouteModelArgument<TName extends string> = TName extends RouteModelName
  ? TName
  : UnknownRouteModel<TName>

/**
 * The model a parameter binds, from `routes/types.ts`. For a name it does not have, the name is
 * the type error; what it gives is `any`, so the rest of the line adds no second error.
 */
export type RouteModelOf<TName extends string> = TName extends RouteModelName
  ? RouteModels[TName]
  : // biome-ignore lint/suspicious/noExplicitAny: the name itself is already the error.
    any

/**
 * The model route model binding loaded for a route parameter, in middleware, like Laravel's
 * `$request->route('post')`. Typed from `routes/types.ts`.
 *
 * ```ts
 * async handle(request: Request, next: Next) {
 *   const post = routeModel(request, 'post')
 *   if (post.locked) abort(423, 'This post is locked.')
 *   return next()
 * }
 * ```
 *
 * Marg loads the models right after the route's `auth`, `guest` and Throttle middleware (first,
 * when it has none), so middleware listed after those can read them.
 */
export function routeModel<const TName extends RouteModelName | (string & {})>(
  request: object,
  name: RouteModelArgument<TName>,
): RouteModelOf<TName> {
  return boundModel(request, name, `routeModel(request, '${name}')`) as RouteModelOf<TName>
}

function upperFirst(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1)
}
