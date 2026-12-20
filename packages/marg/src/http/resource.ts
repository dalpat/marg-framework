/**
 * Resource routes, like Laravel's `Route::resource()`: the paths and names of the standard
 * controller methods. `route.ts` adds them to the route file.
 */
import { camelCase, singular } from '../orm/naming.js'
import type { HttpMethod } from './route.js'

/** The standard methods of a resource controller, in the order their routes are made. */
export const resourceMethods = [
  'index',
  'create',
  'store',
  'show',
  'edit',
  'update',
  'destroy',
] as const

/** A standard method of a resource controller. */
export type ResourceMethod = (typeof resourceMethods)[number]

/** The standard methods of an API resource: no `create` and `edit` (those show HTML forms). */
export type ApiResourceMethod = Exclude<ResourceMethod, 'create' | 'edit'>

/** The methods each kind of resource can have. */
export const resourceKinds = {
  resource: resourceMethods,
  apiResource: resourceMethods.filter((method) => method !== 'create' && method !== 'edit'),
} as const satisfies Record<string, readonly ResourceMethod[]>

export type ResourceKind = keyof typeof resourceKinds

/** A resource path, read: `'/admin/posts.comments'`. */
export interface ResourcePath {
  /** The plain path in front: `'/admin'`. */
  readonly prefix: string
  /** The name, the start of each route name: `'posts.comments'`. */
  readonly name: string
  /** The resources, outer first: `['posts', 'comments']`. */
  readonly segments: readonly string[]
}

/** What `.shallow()` and `.parameters()` change. */
export interface ResourceShape {
  readonly shallow: boolean
  /** A parameter name per segment: `{ posts: 'article' }`. */
  readonly parameters: Readonly<Record<string, string>>
}

/** One route of a resource. */
export interface ResourceRoute {
  readonly method: HttpMethod
  readonly path: string
  readonly action: ResourceMethod
  readonly name: string
}

/**
 * Reads a resource path. The last segment is the resource, with dots for nesting
 * (`'/posts.comments'`); the segments before it are a plain prefix (`'/admin/posts'`), like Laravel.
 */
export function parseResourcePath(path: string, call: string): ResourcePath {
  const parts = path.split('/').filter((part) => part !== '')
  const name = parts.pop()
  if (name === undefined) {
    throw new Error(`${call}: the path needs the resource's name, like '/posts'.`)
  }
  if ([...parts, name].some((part) => /[:*{}]/.test(part))) {
    const nested = [...parts, name].filter((part) => !/[:*{}]/.test(part)).join('.')
    const shape = resourceRoutes(
      { prefix: '', name: nested, segments: nested.split('.') },
      ['show'],
      { shallow: false, parameters: {} },
    )[0]
    throw new Error(
      `${call}: write a nested resource with a dot: ${call.replace(/\(.*$/, '')}('/${nested}', …) ` +
        `gives ${shape?.path}.`,
    )
  }
  const segments = name.split('.')
  if (segments.some((segment) => segment === '')) {
    throw new Error(`${call}: a resource name can't have an empty part, like 'posts..comments'.`)
  }
  return { prefix: join(...parts), name, segments }
}

/**
 * The parameter of a resource segment: its singular, in camelCase (`posts` → `post`,
 * `blog-posts` → `blogPost`), the same name `marg make:controller` uses.
 */
export function resourceParameter(segment: string) {
  return camelCase(singular(segment.replaceAll('-', '_')))
}

/**
 * The routes of a resource for the given methods, in Laravel's order:
 *
 * | Method    | Path                | Action  |
 * | --------- | ------------------- | ------- |
 * | GET       | /posts              | index   |
 * | GET       | /posts/create       | create  |
 * | POST      | /posts              | store   |
 * | GET       | /posts/:post        | show    |
 * | GET       | /posts/:post/edit   | edit    |
 * | PUT/PATCH | /posts/:post        | update  |
 * | DELETE    | /posts/:post        | destroy |
 */
export function resourceRoutes(
  resource: ResourcePath,
  methods: readonly ResourceMethod[],
  shape: ResourceShape,
): ResourceRoute[] {
  const parameter = (segment: string) => shape.parameters[segment] ?? resourceParameter(segment)
  const last = resource.segments.at(-1) ?? ''
  const parents = resource.segments
    .slice(0, -1)
    .flatMap((segment) => [segment, `:${parameter(segment)}`])
  const collection = join(resource.prefix, ...parents, last)
  const member = shape.shallow
    ? join(resource.prefix, last, `:${parameter(last)}`)
    : join(collection, `:${parameter(last)}`)
  const memberName = shape.shallow ? last : resource.name

  const routes: Record<ResourceMethod, [HttpMethod, string, string][]> = {
    index: [['GET', collection, resource.name]],
    create: [['GET', join(collection, 'create'), resource.name]],
    store: [['POST', collection, resource.name]],
    show: [['GET', member, memberName]],
    edit: [['GET', join(member, 'edit'), memberName]],
    update: [
      ['PUT', member, memberName],
      ['PATCH', member, memberName],
    ],
    destroy: [['DELETE', member, memberName]],
  }
  return resourceMethods
    .filter((method) => methods.includes(method))
    .flatMap((action) =>
      routes[action].map(([method, path, name]) => ({
        method,
        path,
        action,
        name: `${name}.${action}`,
      })),
    )
}

function join(...parts: string[]) {
  const segments = parts.flatMap((part) => part.split('/')).filter((segment) => segment !== '')
  return `/${segments.join('/')}`
}

/** How many letters differ between two words (added, removed or changed). */
export function editDistance(a: string, b: string) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + cost,
      )
    }
    previous = current
  }
  return previous[b.length] ?? 0
}
