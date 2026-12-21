/**
 * `route('posts.show', { post: 1 })`: the URL of a named route, like Laravel's `route()`. The names
 * and their parameters are typed from `routes/types.ts` (written by `marg route:types`).
 */
import { type LoadedConfig, loadedConfigToken } from '../core/config.js'
import { currentFacadeRoot } from '../core/facade.js'
import { currentRequest } from '../core/request-context.js'
import { TrustedHosts } from '../core/trusted-hosts.js'
import { isModel } from '../orm/model-meta.js'
import { editDistance } from './resource.js'
import type { RouteDefinition } from './route.js'

/**
 * The app's named routes, by name. `routes/types.ts` (written by `marg route:types`) adds them:
 *
 * ```ts
 * declare module 'marg/http' {
 *   interface RouteNames {
 *     'posts.show': { path: '/api/posts/:post'; parameters: 'post' }
 *   }
 * }
 * ```
 */
// biome-ignore lint/suspicious/noEmptyInterface: routes/types.ts adds the app's route names.
export interface RouteNames {}

/** The name of a route in `routes/types.ts`: `'posts.show'`. */
export type RouteName = keyof RouteNames & string

/**
 * The models that route parameters bind, by parameter name, for `this.route('post')` in a request
 * class, `routeModel(request, 'post')` and `.bindBy()`. `routes/types.ts` adds them:
 *
 * ```ts
 * declare module 'marg/http' {
 *   interface RouteModels {
 *     post: Post
 *   }
 * }
 * ```
 */
// biome-ignore lint/suspicious/noEmptyInterface: routes/types.ts adds the bound models.
export interface RouteModels {}

/** A route parameter that binds a model, in `routes/types.ts`: `'post'`. */
export type RouteModelName = keyof RouteModels & string

/** The type error for a parameter that binds no model in `routes/types.ts`. */
export type UnknownRouteModel<TName extends string> =
  `No route binds a model to :${TName}. Added the route? Run: marg route:types`

/** What `routes/types.ts` says about a route. */
interface RouteInfo {
  readonly path: string
  /** The parameters it needs: `'post' | 'comment'`, or `never`. */
  readonly parameters: string
  /** The parameters in optional parts of the path (`{/:page}`). */
  readonly optional?: string
  /** The models its parameters bind: `{ post: Post }`. */
  readonly models?: object
}

type InfoOf<TName extends RouteName> = RouteNames[TName] extends RouteInfo
  ? RouteNames[TName]
  : never
type RequiredOf<TName extends RouteName> = InfoOf<TName>['parameters']
type OptionalOf<TName extends RouteName> =
  InfoOf<TName> extends {
    readonly optional: infer Optional extends string
  }
    ? Optional
    : never

type ModelsOf<TName extends RouteName> =
  InfoOf<TName> extends {
    readonly models: infer Models extends object
  }
    ? Models
    : Record<never, never>

/** A model the route binds to this parameter: `route('posts.show', { post })`. */
type ModelFor<
  TName extends RouteName,
  TParameter extends string,
> = TParameter extends keyof ModelsOf<TName> ? ModelsOf<TName>[TParameter] : never

/** A value for a route parameter: `{ post: 1 }`. */
export type RouteParameterValue = string | number

/** A value for the query string: `{ page: 2, tags: ['a', 'b'] }`. `null` and `undefined` are left out. */
export type RouteQueryValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly (string | number | boolean)[]

/** The parameters of a named route; other keys become the query string. */
export type RouteParameters<TName extends RouteName> = {
  readonly [Name in RequiredOf<TName>]: RouteParameterValue | ModelFor<TName, Name>
} & { readonly [Name in OptionalOf<TName>]?: RouteParameterValue | ModelFor<TName, Name> } & {
  // The models are here only so the parameters above fit; a model in the query is refused.
  readonly [key: string]: RouteQueryValue | ModelsOf<TName>[keyof ModelsOf<TName>]
}

/** How `route()` writes the URL. */
export interface RouteUrlOptions {
  /** `false`: the path only (`/api/posts/1`), like Laravel's `route($name, $parameters, false)`. */
  readonly absolute?: boolean
}

type UnionToIntersection<U> = (U extends unknown ? (union: U) => void : never) extends (
  intersection: infer I,
) => void
  ? I
  : never

/** The one parameter of a route, or `never` when it has none or several. */
type OnlyParameter<TName extends RouteName> = [RequiredOf<TName>] extends [never]
  ? never
  : [RequiredOf<TName>] extends [UnionToIntersection<RequiredOf<TName>>]
    ? [OptionalOf<TName>] extends [never]
      ? RequiredOf<TName>
      : never
    : never

/** A bare model, for a route with one parameter that binds it: `route('posts.show', post)`. */
type BareModel<TName extends RouteName> = ModelFor<TName, OnlyParameter<TName>>

/** What `route()` takes after the name: the parameters (needed when the path has some), then options. */
export type RouteArguments<TName extends RouteName> = [RequiredOf<TName>] extends [never]
  ? [parameters?: RouteParameters<TName>, options?: RouteUrlOptions]
  : [parameters: RouteParameters<TName> | BareModel<TName>, options?: RouteUrlOptions]

/** The type error for a name that is not in `routes/types.ts`. */
export type UnknownRouteName<TName extends string> =
  `Unknown route name '${TName}'. Added a route? Run: marg route:types`

/**
 * The URL of a named route: absolute, with the scheme and host of the current request when the
 * host is trusted (`APP_URL`'s host and its subdomains, `STATEFUL_DOMAINS`, `TRUSTED_HOSTS`; a
 * trusted proxy's `X-Forwarded-Host` too), else `APP_URL`. Outside a request (a command, a job):
 * `APP_URL`; in a test: the URL of the app under test. Parameters the path does not use become
 * the query string.
 *
 * ```ts
 * route('posts.show', { post: 1 })                      // 'http://localhost:3000/api/posts/1'
 * route('posts.show', { post })                         // a model: its route key (`id`, `routeKey`, `.bindBy()`)
 * route('posts.index', { page: 2 })                     // 'http://localhost:3000/api/posts?page=2'
 * route('posts.show', { post: 1 }, { absolute: false }) // '/api/posts/1'
 * ```
 */
export function route<const TName extends RouteName | (string & {})>(
  name: TName extends RouteName ? TName : UnknownRouteName<TName>,
  ...[parameters, options]: TName extends RouteName
    ? RouteArguments<TName>
    : [parameters?: Readonly<Record<string, RouteQueryValue>>, options?: RouteUrlOptions]
): string {
  const root = currentFacadeRoot()
  const named = root?.boundValue(NamedRoutes)
  if (named instanceof Error) throw named
  if (!(named instanceof NamedRoutes)) {
    throw new Error(
      `route('${name}') needs the running app. Call it in a controller, a command or a test, not ` +
        'at the top of a file.',
    )
  }
  const values = (parameters ?? {}) as Readonly<Record<string, unknown>>
  return named.url(name, values, options ?? {}, origin())
}

/** In a test, the URL of the app under test (`marg/testing` binds it). @internal */
export const testAppUrlToken = Symbol('marg.testAppUrl')

/**
 * The scheme and host for absolute URLs: the request's when its host is trusted, else
 * `APP_URL`. Outside a request: the app under test (in a test), else `APP_URL`.
 */
function origin() {
  const root = currentFacadeRoot()
  const config = root?.boundValue(loadedConfigToken) as LoadedConfig | undefined
  const url = (config?.app as { url?: unknown } | undefined)?.url
  const appUrl = (typeof url === 'string' ? url : 'http://localhost').replace(/\/+$/, '')
  const request = currentRequest()
  if (request !== undefined) {
    const trusted = root?.boundValue(TrustedHosts)
    return trusted instanceof TrustedHosts && trusted.trusts(request.host)
      ? `${request.scheme}://${request.host}`
      : appUrl
  }
  const testUrl = root?.boundValue(testAppUrlToken)
  return typeof testUrl === 'string' ? testUrl : appUrl
}

/** A model class, as `route()` checks it. */
type ModelClassOf = abstract new (...args: never[]) => object

/** A named route, as `route()` and `marg route:types` use it. */
export interface NamedRoute {
  readonly name: string
  readonly path: string
  /** The parameters the path needs, in order. */
  readonly parameters: readonly string[]
  /** The parameters in optional parts of the path (`{/:page}`). */
  readonly optional: readonly string[]
}

/**
 * The app's named routes. Made at start-up from the route files: two routes with one name stop
 * the app (PUT and PATCH to the same controller method, a resource's `update`, share one).
 */
export class NamedRoutes {
  private readonly routes = new Map<string, NamedRoute & { readonly definition: RouteDefinition }>()
  /** Route name -> parameter -> the model class it binds (known once the app has started). */
  private bound = new Map<string, ReadonlyMap<string, ModelClassOf>>()

  constructor(definitions: readonly RouteDefinition[]) {
    for (const definition of definitions) {
      const { name } = definition
      if (name === undefined) continue
      const known = this.routes.get(name)
      if (known !== undefined) {
        const first = known.definition
        const samePlace =
          first.path === definition.path &&
          first.controller === definition.controller &&
          first.action === definition.action
        if (samePlace) continue
        throw new Error(
          `Two routes are named '${name}': ${describe(first)} and ${describe(definition)}. ` +
            (first.resource !== undefined || definition.resource !== undefined
              ? "Resources name their routes themselves: put one in Route.group({ name: 'api.' }, () => { … }) to give its names a prefix."
              : 'Give each route its own name.'),
        )
      }
      this.routes.set(name, {
        name,
        path: definition.path,
        ...pathParameters(definition.path),
        definition,
      })
    }
  }

  /** The model classes the routes bind, so `route()` can refuse a model of another class. @internal */
  useBindings(bound: ReadonlyMap<string, ReadonlyMap<string, ModelClassOf>>) {
    this.bound = new Map(bound)
  }

  /** Every named route, in the order the route files name them. */
  list(): NamedRoute[] {
    return [...this.routes.values()].map(({ name, path, parameters, optional }) => ({
      name,
      path,
      parameters,
      optional,
    }))
  }

  /** The URL of a named route. `origin` (`https://example.com`) goes in front, unless `absolute: false`. */
  url(
    name: string,
    parameters: Readonly<Record<string, unknown>>,
    options: RouteUrlOptions,
    origin: string,
  ): string {
    const named = this.routes.get(name)
    if (named === undefined) {
      const near = closest(name, [...this.routes.keys()])
      throw new Error(
        `route('${name}'): no route has this name.${near === undefined ? '' : ` Did you mean '${near}'?`} ` +
          'Name a route with .name() in routes/api.ts or routes/web.ts; `marg route:list` shows the names ' +
          '(and `marg route:types` puts them in routes/types.ts, for the editor).',
      )
    }
    if (isModel(parameters)) {
      // A bare model: the route's one parameter (Laravel's `route('posts.show', $post)`).
      const all = [...named.parameters, ...named.optional]
      if (all.length !== 1) {
        throw new Error(
          `route('${name}'): a bare model fits a route with one parameter; this one has ` +
            `${all.length === 0 ? 'none' : all.join(', ')}. Pass them by name: route('${name}', ` +
            `{ ${all.map((key) => `${key}: …`).join(', ')} }).`,
        )
      }
      parameters = { [all[0] as string]: parameters }
    }
    const given = (key: string) => {
      const value = parameters[key]
      return value !== undefined && value !== null && value !== ''
    }
    const parameterValue = (key: string): unknown => {
      const value = parameters[key]
      return isModel(value) ? this.routeKeyValue(name, named.definition, key, value) : value
    }
    const missing = named.parameters.filter((key) => !given(key))
    if (missing.length > 0) {
      const all = named.parameters.map((key) => `${key}: …`).join(', ')
      throw new Error(
        `route('${name}') needs the parameter${missing.length === 1 ? '' : 's'} ${missing.join(', ')} ` +
          `(${named.path}). Pass ${missing.length === 1 ? 'it' : 'them'}: route('${name}', { ${all} }).`,
      )
    }
    const path = fillPath(named.path, (key, wildcard) => {
      if (!given(key)) return undefined
      const value = parameterValue(key)
      if (!isScalar(value) && !(wildcard && Array.isArray(value) && value.every(isScalar))) {
        throw new Error(
          `route('${name}'): the parameter ${key} is ${Array.isArray(value) ? 'a list' : `an ${typeof value}`}. ` +
            `Pass text, a number or a model, like ${key}.id.`,
        )
      }
      const parts = Array.isArray(value) ? value : wildcard ? String(value).split('/') : [value]
      return parts.map((part) => encodeSegment(String(part))).join('/')
    })
    const used = new Set([...named.parameters, ...named.optional])
    const query = Object.entries(parameters)
      .filter(([key]) => !used.has(key))
      .flatMap(([key, value]) => {
        const items: unknown[] = Array.isArray(value) ? value : [value]
        if (items.some((item) => item !== null && item !== undefined && !isScalar(item))) {
          throw new Error(
            `route('${name}'): the query value ${key} is ${Array.isArray(value) ? 'a list with an object' : 'an object'}. ` +
              'Pass text, a number, a boolean or a list of them.',
          )
        }
        return items
          .filter((item) => item !== undefined && item !== null)
          .map((item) => `${encodeURIComponent(key)}=${encodeURIComponent(queryText(item))}`)
      })
      .join('&')
    const url = query === '' ? path : `${path}?${query}`
    return options.absolute === false ? url : `${origin}${url}`
  }

  /**
   * The value a model gives for a route parameter: the column the route binds by (`.bindBy()`),
   * else the model's `routeKey` (`id` by default).
   */
  private routeKeyValue(
    name: string,
    definition: RouteDefinition,
    key: string,
    model: object,
  ): unknown {
    const modelClass = model.constructor as ModelClassOf & { routeKey?: unknown }
    const expected = this.bound.get(name)?.get(key)
    if (expected !== undefined && !(model instanceof expected)) {
      throw new Error(
        `route('${name}'): the parameter ${key} is a ${modelClass.name}, but the route binds a ` +
          `${expected.name} to :${key}. Pass a ${expected.name}.`,
      )
    }
    const column =
      definition.bindBy?.[key] ??
      (typeof modelClass.routeKey === 'string' ? modelClass.routeKey : 'id')
    const value = (model as Record<string, unknown>)[column]
    if (value === undefined || value === null || value === '') {
      throw new Error(
        `route('${name}'): the ${modelClass.name} for ${key} has no ${column}` +
          (column === 'id' ? ' (it was never saved).' : '.'),
      )
    }
    return typeof value === 'bigint' ? String(value) : value
  }
}

/** `GET /api/posts/:post (PostController.show, routes/api.ts)` */
function describe(route: RouteDefinition) {
  return `${route.method} ${route.path} (${route.controller.name}.${route.action}, routes/${route.file ?? 'api'}.ts)`
}

/** Text, a number or a boolean. */
function isScalar(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

/** A path segment, encoded. `.` and `..` too (`%2E`, like Laravel): a browser would resolve them. */
function encodeSegment(text: string) {
  const encoded = encodeURIComponent(text)
  return encoded === '.' || encoded === '..' ? encoded.replaceAll('.', '%2E') : encoded
}

/** Like PHP: `true` is 1, `false` is 0. */
function queryText(value: unknown) {
  if (value === true) return '1'
  if (value === false) return '0'
  return String(value)
}

/** The parameters of a path (`:post`, `*path`), and those in optional parts (`{/:page}`). */
export function pathParameters(path: string) {
  const parameters: string[] = []
  const optional: string[] = []
  let depth = 0
  for (const match of path.matchAll(/\\.|[{}]|[:*]([A-Za-z_$][\w$]*)/g)) {
    if (match[0] === '{') depth++
    else if (match[0] === '}') depth--
    else if (match[1] !== undefined) {
      const list = depth > 0 ? optional : parameters
      if (!parameters.includes(match[1]) && !optional.includes(match[1])) list.push(match[1])
    }
  }
  return { parameters, optional }
}

/**
 * Puts the parameters into a path. An optional part (`{/:page}`) is left out when one of its
 * parameters is missing.
 */
function fillPath(path: string, value: (name: string, wildcard: boolean) => string | undefined) {
  let index = 0
  const part = (inGroup: boolean): { text: string; complete: boolean } => {
    let text = ''
    let complete = true
    while (index < path.length) {
      const character = path[index] as string
      if (character === '\\') {
        text += path[index + 1] ?? ''
        index += 2
        continue
      }
      if (character === '{') {
        index++
        const group = part(true)
        if (group.complete) text += group.text
        continue
      }
      if (character === '}' && inGroup) {
        index++
        return { text, complete }
      }
      const name = /^[:*]([A-Za-z_$][\w$]*)/.exec(path.slice(index))
      if (name?.[1] !== undefined) {
        index += name[0].length
        const filled = value(name[1], character === '*')
        if (filled === undefined) complete = false
        else text += filled
        continue
      }
      text += character
      index++
    }
    return { text, complete }
  }
  return part(false).text
}

/** The known name nearest to a typo (at most two letters off), if any. */
function closest(name: string, names: readonly string[]) {
  let best: { name: string; distance: number } | undefined
  for (const known of names) {
    const distance = editDistance(name, known)
    if (distance <= 2 && (best === undefined || distance < best.distance)) {
      best = { name: known, distance }
    }
  }
  return best?.name
}
