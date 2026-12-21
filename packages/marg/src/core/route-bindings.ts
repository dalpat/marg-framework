/**
 * Route model binding, like Laravel's implicit binding: a controller method parameter typed with
 * a model and named like a route parameter (`show(post: Post)` on `/posts/:post`) gets the model
 * whose route key (`id`, the model's `static routeKey`, or the route's `.bindBy()`) is the URL's
 * value. No row, or a value that can't be one: 404 `No Post found.`
 *
 * On a nested route (`/posts/:post/comments/:comment`) each model must belong to the one before
 * it: Marg looks the comment up through the post's `comments()` relation (Laravel's way), or else
 * through the comment's `post()` belongsTo. `.withoutScopedBindings()` turns that off.
 *
 * Marg plans the binding of each route at start-up (from the parameter types it reads from the
 * source, or from the list `marg build` saved) and loads the models in the middleware
 * interceptor, right after the route's `auth`, `guest` and Throttle middleware. Each model is
 * loaded once per request; the controller, its request class (`this.route('post')`) and later
 * middleware (`routeModel(request, 'post')`) share it. @internal
 */
import { createParamDecorator, type ExecutionContext, type Type } from '@nestjs/common'
import type { MiddlewareUse } from '../http/middleware.js'
import type { RouteDefinition } from '../http/route.js'
import { boundModel, startBinding } from '../http/route-models.js'
import { pathParameters } from '../http/route-url.js'
import { isThrottle } from '../http/throttle.js'
import { ModelError, ModelNotFoundException } from '../orm/errors.js'
import { callRelation, isModelClass, modelMeta } from '../orm/model-meta.js'
import { camelCase, plural } from '../orm/naming.js'
import { BelongsTo, Relation } from '../orm/relations.js'
import { type Column, tableInfo } from '../orm/table-info.js'
import { hasParameterDecorator } from './form-requests.js'
import type { MethodParameter } from './injection.js'
import { RouteError } from './nest-routes.js'

/** A model class, as binding uses it. */
interface BindableModel {
  new (attributes?: never): object
  readonly name: string
  readonly routeKey?: unknown
  readonly table?: string | undefined
  query(): BindingQuery
}

/** The query calls binding makes. */
interface BindingQuery {
  where(column: string, value: unknown): BindingQuery
  first(): Promise<object | null>
}

/** How a nested model is found through the model before it. */
type ParentLink =
  /** `post.comments()`: the parent's relation (hasMany, hasOne or belongsToMany). */
  | { readonly parameter: string; readonly via: 'parent'; readonly relation: string }
  /** `comment.post()`: the child's belongsTo, so `comments.post_id = post.id`. */
  | {
      readonly parameter: string
      readonly via: 'child'
      readonly foreignKey: string
      readonly ownerKey: string
    }

/** One route parameter that binds a model. */
export interface ModelBinding {
  /** The route parameter and the method parameter: `post`. */
  readonly parameter: string
  /** The position of the method parameter; -1 for a parent the method does not take. */
  readonly index: number
  readonly model: BindableModel
  /** The column (camelCase) to look it up by. */
  readonly column: string
  /** Where the column comes from, for messages. */
  readonly columnFrom: string
  /** The model before it on a nested route, which it must belong to. */
  readonly parent?: ParentLink
  /** Where the model class is (for `routes/types.ts`). */
  readonly source?: { readonly file: string; readonly exportName: string }
}

/** The bindings of one route. */
export interface RouteBindings {
  readonly route: RouteDefinition
  /** In path order. */
  readonly bindings: readonly ModelBinding[]
}

/** What `planRouteBindings` found. */
export interface BindingPlan {
  readonly routes: readonly RouteBindings[]
  /** Mistakes that stop start-up. */
  readonly problems: readonly string[]
  /** What start-up says, but starts anyway: a nested resource's list that is not scoped. */
  readonly warnings: readonly string[]
}

type MethodParameters = (
  target: Type,
  method: string,
) => Promise<readonly MethodParameter[] | undefined>

/** Parameters Marg's own decorator fills: `method:index`, per controller (a second start). */
const boundByMarg = new WeakMap<object, Set<string>>()

/**
 * The bindings of each route of the route files. A route's parameter binds a model when the
 * controller method has a parameter of that name, typed with a model, and without a decorator.
 * (A model-typed parameter that no route parameter matches is `checkControllerParameters`'
 * problem.) Controllers with Nest's own `@Get()` decorators are not in the route files: Nest's rules.
 */
export async function planRouteBindings(
  routes: readonly RouteDefinition[],
  methodParameters: MethodParameters,
): Promise<BindingPlan> {
  const plans: RouteBindings[] = []
  const problems = new Set<string>()
  const warnings = new Set<string>()
  /** Per `.bindBy()` object (shared by a resource's routes): the keys some route binds. */
  const used = new Map<
    Readonly<Record<string, string>>,
    { route: RouteDefinition; keys: Set<string> }
  >()

  for (const route of routes) {
    const controller = route.controller as Type
    const parameters = (await methodParameters(controller, route.action)) ?? []
    const { parameters: required, optional } = pathParameters(route.path)
    const inPath = [...required, ...optional]
    const where = describeRoute(route)

    const found: Omit<ModelBinding, 'parent'>[] = []
    for (const [index, parameter] of parameters.entries()) {
      const type = parameter.type
      if (!isModelClass(type) || !inPath.includes(parameter.name)) continue
      if (
        hasParameterDecorator(controller, route.action, index) &&
        !boundByMarg.get(controller)?.has(`${route.action}:${index}`)
      ) {
        continue // `@Param('post') post: Post`: Nest's rules
      }
      found.push(
        bindingFor(
          route,
          where,
          parameter.name,
          index,
          type as unknown as BindableModel,
          parameter.typeSource,
        ),
      )
    }
    found.sort((a, b) => inPath.indexOf(a.parameter) - inPath.indexOf(b.parameter))

    const bindings = scopeBindings(route, inPath, found, where, problems)
    const parent = inPath.at(-1)
    if (
      route.resource !== undefined &&
      (route.action === 'index' || route.action === 'store') &&
      parent !== undefined &&
      !bindings.some((binding) => binding.parameter === parent)
    ) {
      // Laravel's trap: /posts/9/comments lists every post's comments. Allowed, but said.
      warnings.add(
        `${where}: a nested resource's ${route.action}() does not take the ${parent}, so it is ` +
          `not scoped to it (and a missing ${parent} is no 404). Take \`${parent}: ` +
          `${upperFirst(parent)}\` and use its relation, or make the controller with ` +
          `\`--parent=${upperFirst(parent)}\`. Ignore this if it should see them all.`,
      )
    }
    if (route.bindBy !== undefined) {
      const entry = used.get(route.bindBy) ?? { route, keys: new Set<string>() }
      for (const binding of bindings) entry.keys.add(binding.parameter)
      used.set(route.bindBy, entry)
    }
    if (bindings.length > 0) plans.push({ route, bindings })
  }

  for (const [bindBy, { route, keys }] of used) {
    for (const key of Object.keys(bindBy)) {
      if (keys.has(key)) continue
      problems.add(
        `${describeRoute(route)}: .bindBy({ ${key}: '${bindBy[key]}' }), but ` +
          `${route.controller.name}.${route.action}() takes no model for :${key}, so nothing is ` +
          `looked up by it. Take the model, like \`${key}: ${upperFirst(key)}\`, or remove it from .bindBy().`,
      )
    }
  }
  return { routes: plans, problems: [...problems], warnings: [...warnings] }
}

/**
 * On a nested route, each bound model must belong to the path parameter right before it, whether
 * the method takes that parent or not: Marg loads the parent too (through the child's belongsTo
 * named after it, `comment.post()`, to know its class), and walks the chain parameter by
 * parameter. `.withoutScopedBindings()` turns that off.
 */
function scopeBindings(
  route: RouteDefinition,
  inPath: readonly string[],
  taken: readonly Omit<ModelBinding, 'parent'>[],
  where: string,
  problems: Set<string>,
): ModelBinding[] {
  if (route.scopeBindings === false) return [...taken]
  const byParameter = new Map<string, ModelBinding>(
    taken.map((binding) => [binding.parameter, binding]),
  )
  // From the deepest parameter up: a parent found here is then scoped by the one before it.
  for (let position = inPath.length - 1; position > 0; position--) {
    const child = byParameter.get(inPath[position] as string)
    if (child === undefined) continue
    const parameter = inPath[position - 1] as string
    let parent = byParameter.get(parameter)
    if (parent === undefined) {
      const model = belongsToClass(child.model, parameter)
      if (model === undefined) {
        problems.add(
          `${where} binds a ${child.model.name} to :${child.parameter}, so Marg checks that it ` +
            `belongs to the :${parameter} before it. The method takes no model for :${parameter}, ` +
            `and ${child.model.name} has no ${parameter}() belongsTo to find it. Add ` +
            `\`${parameter}() { return this.belongsTo(${upperFirst(parameter)}) }\` to ` +
            `${child.model.name} (or take \`${parameter}: ${upperFirst(parameter)}\` in the method), ` +
            'or turn the check off: .withoutScopedBindings() on the route.',
        )
        byParameter.delete(child.parameter)
        continue
      }
      parent = bindingFor(route, where, parameter, -1, model, undefined)
      byParameter.set(parameter, parent)
    }
    const link = findParentLink(parent, child)
    if (link === undefined) {
      problems.add(
        `${where} binds a ${parent.model.name} to :${parent.parameter} and a ` +
          `${child.model.name} to :${child.parameter}, so Marg checks that the ` +
          `${child.parameter} belongs to the ${parent.parameter}, but no relation links them. ` +
          `Add \`${plural(child.parameter)}() { return this.hasMany(${child.model.name}) }\` ` +
          `to ${parent.model.name} (or \`${parent.parameter}() { return this.belongsTo(` +
          `${parent.model.name}) }\` to ${child.model.name}), or turn the check off: ` +
          '.withoutScopedBindings() on the route.',
      )
      byParameter.delete(child.parameter)
      continue
    }
    byParameter.set(child.parameter, { ...child, parent: link })
  }
  return [...byParameter.values()].sort(
    (a, b) => inPath.indexOf(a.parameter) - inPath.indexOf(b.parameter),
  )
}

/** The class a model's belongsTo named after a route parameter points to (`comment.post()`). */
function belongsToClass(model: BindableModel, parameter: string): BindableModel | undefined {
  for (const name of new Set([parameter, camelCase(parameter)])) {
    const relation = relationOf(model, name)
    if (relation instanceof BelongsTo && isModelClass(relation.relatedModel())) {
      return relation.relatedModel() as unknown as BindableModel
    }
  }
  return undefined
}

/** One binding: the column comes from the route's `.bindBy()`, else the model's `routeKey`. */
function bindingFor(
  route: RouteDefinition,
  where: string,
  parameter: string,
  index: number,
  model: BindableModel,
  source: ModelBinding['source'],
): ModelBinding {
  const bindBy = route.bindBy?.[parameter]
  const routeKey = typeof model.routeKey === 'string' ? model.routeKey : 'id'
  return {
    parameter,
    index,
    model,
    column: bindBy ?? routeKey,
    ...(source === undefined ? {} : { source }),
    columnFrom:
      bindBy === undefined
        ? `${model.name}.routeKey`
        : `.bindBy({ ${parameter}: '${bindBy}' }) of ${where}`,
  }
}

/** The start-up error for the plan's problems, or `undefined` when there are none. */
export function bindingProblems(plan: BindingPlan): Error | undefined {
  if (plan.problems.length === 0) return undefined
  const count = plan.problems.length === 1 ? 'a problem' : `${plan.problems.length} problems`
  return new RouteError(
    [
      `The app cannot start: route model binding has ${count}.`,
      ...plan.problems.map((problem) => `  - ${problem}`),
    ].join('\n'),
  )
}

/** Route name -> parameter -> the model class it binds, for `route()`. */
export function boundModelsByName(plan: BindingPlan) {
  const byName = new Map<string, Map<string, abstract new (...args: never[]) => object>>()
  for (const { route, bindings } of plan.routes) {
    if (route.name === undefined) continue
    const models = byName.get(route.name) ?? new Map()
    for (const binding of bindings) models.set(binding.parameter, binding.model)
    byName.set(route.name, models)
  }
  return byName
}

/**
 * How the child is found through the parent: the parent's relation named after the child
 * parameter's plural (`post.comments()`, Laravel's way), else the child's belongsTo named after
 * the parent parameter (`comment.post()`). Each must point to the other's class.
 */
function findParentLink(
  parent: Omit<ModelBinding, 'parent'>,
  child: Omit<ModelBinding, 'parent'>,
): ParentLink | undefined {
  const names = (parameter: string, model: BindableModel, many: boolean) => {
    const own = camelCase(model.name.charAt(0).toLowerCase() + model.name.slice(1))
    return [...new Set(many ? [plural(parameter), plural(own)] : [parameter, own])]
  }
  for (const name of names(child.parameter, child.model, true)) {
    const relation = relationOf(parent.model, name)
    if (relation === undefined || relation instanceof BelongsTo) continue
    if (isSameOrSubclass(child.model, relation.relatedModel())) {
      return { parameter: parent.parameter, via: 'parent', relation: name }
    }
  }
  for (const name of names(parent.parameter, parent.model, false)) {
    const relation = relationOf(child.model, name)
    if (!(relation instanceof BelongsTo)) continue
    if (isSameOrSubclass(parent.model, relation.relatedModel())) {
      return {
        parameter: parent.parameter,
        via: 'child',
        foreignKey: relation.keyName(),
        ownerKey: relation.ownerKeyName(),
      }
    }
  }
  return undefined
}

/** The relation a model's method gives (on a new, empty model: no query runs). */
function relationOf(model: BindableModel, name: string): Relation<never, never> | undefined {
  const method = modelMeta(model).relations.get(name)
  if (method === undefined) return undefined
  try {
    const relation = callRelation(new model(), name, method)
    return relation instanceof Relation ? (relation as Relation<never, never>) : undefined
  } catch {
    return undefined
  }
}

function isSameOrSubclass(model: object, related: unknown) {
  return (
    model === related ||
    (typeof related === 'function' && Object.prototype.isPrototypeOf.call(related, model))
  )
}

/** Marg's parameter decorator: the bound model of that parameter, from the request. */
const BoundModelParameter = createParamDecorator((name: string, context: ExecutionContext) =>
  boundModel(context.switchToHttp().getRequest(), name, `the parameter ${name}`),
)

/** Where a route's bindings are kept on its controller method: path -> bindings. */
const bindingsKey = 'marg:bindings'

/**
 * Gives each bound method parameter Marg's decorator (as if `@BoundModel('post')` were written),
 * and keeps each route's bindings on its method, for the middleware interceptor.
 */
export function applyRouteBindings(plan: BindingPlan) {
  const byMethod = new Map<object, Map<string, RouteBindings>>()
  for (const route of plan.routes) {
    const { controller, action } = route.route
    const method = (controller.prototype as Record<string, object>)[action] as object
    const paths = byMethod.get(method) ?? new Map<string, RouteBindings>()
    paths.set(route.route.path, route)
    byMethod.set(method, paths)

    const marked = boundByMarg.get(controller) ?? new Set<string>()
    boundByMarg.set(controller, marked)
    for (const binding of route.bindings) {
      if (binding.index < 0) continue // a parent only checked (and readable), not passed
      const key = `${action}:${binding.index}`
      if (marked.has(key)) continue
      BoundModelParameter(binding.parameter)(controller.prototype, action, binding.index)
      marked.add(key)
    }
  }
  for (const [method, paths] of byMethod) Reflect.defineMetadata(bindingsKey, paths, method)
}

/** Express's request, as binding reads it. */
interface BindingRequest {
  readonly params?: Readonly<Record<string, string | undefined>>
  /** The route Express matched: its path is the one the route file gave. */
  readonly route?: { readonly path?: unknown }
}

/** The bindings of the route a request reached, if it binds models. */
export function routeBindingsFor(handler: object, request: object) {
  const paths: Map<string, RouteBindings> | undefined = Reflect.getMetadata(bindingsKey, handler)
  if (paths === undefined) return undefined
  const path = (request as BindingRequest).route?.path
  if (typeof path === 'string' && paths.has(path)) return paths.get(path)
  // One path (or Express gave none): the method's routes all bind the same parameters.
  return paths.size === 1 ? [...paths.values()][0] : undefined
}

/**
 * Where binding runs in a middleware list: right after the last `auth`, `guest` or Throttle (so
 * a guest gets 401, and a limited client 429, before any lookup); first when there is none.
 */
export function bindingPosition(chain: readonly MiddlewareUse[]) {
  let position = 0
  for (const [index, use] of chain.entries()) {
    if (typeof use.middleware === 'string' || isThrottle(use.middleware)) position = index + 1
  }
  return position
}

/** Starts the request's binding state, so `routeModel()` can say what is not loaded yet. */
export function prepareBinding(request: object, bindings: RouteBindings) {
  return startBinding(
    request,
    bindings.bindings.map((binding) => binding.parameter),
    describeRoute(bindings.route),
  )
}

/** Loads the route's models, in path order: one query each. 404 when one is not found. */
export async function bindModels(request: object, bindings: RouteBindings) {
  const state = prepareBinding(request, bindings)
  const params = (request as BindingRequest).params ?? {}
  for (const binding of bindings.bindings) {
    const text = params[binding.parameter]
    if (text === undefined) continue // in an optional part of the path ({/:post})
    const info = await tableInfo(binding.model)
    const column = info.columns.get(binding.column)
    if (column === undefined) {
      throw new ModelError(
        `${binding.columnFrom} is '${binding.column}', but the table '${info.table}' of ` +
          `${binding.model.name} has no such column, so Marg can't look up :${binding.parameter}. ` +
          `Its columns are: ${[...info.columns.keys()].join(', ')}.`,
      )
    }
    const value = routeKeyValue(binding, column, info.family, text)
    if (value === undefined) throw new ModelNotFoundException(binding.model.name)
    const parent =
      binding.parent === undefined ? undefined : state.models.get(binding.parent.parameter)
    const model = await scopedQuery(binding, parent).where(binding.column, value).first()
    if (model === null) throw new ModelNotFoundException(binding.model.name)
    state.models.set(binding.parameter, model)
  }
  state.bound = true
}

/** The query for a binding: through the model before it on a nested route. */
function scopedQuery(binding: ModelBinding, parent: object | undefined): BindingQuery {
  const link = binding.parent
  if (link === undefined || parent === undefined) return binding.model.query()
  if (link.via === 'child') {
    const key = (parent as Record<string, unknown>)[link.ownerKey]
    return binding.model.query().where(link.foreignKey, key)
  }
  const method = modelMeta(parent.constructor as BindableModel).relations.get(link.relation)
  return callRelation(parent, link.relation, method as never) as unknown as BindingQuery
}

/** Types whose values are text on PostgreSQL (others, like `inet` or an enum, are refused). */
const pgsqlText = new Set(['varchar', 'text', 'bpchar', 'char', 'citext', 'name'])

/**
 * The value to look up, from the URL's text, or `undefined` when no row can have it (then no
 * query runs: PostgreSQL would fail on `abc` for a number, not find nothing). Whole numbers for
 * integer columns (in range), numbers for decimals, UUIDs for `uuid`, text for text.
 */
function routeKeyValue(
  binding: ModelBinding,
  column: Column,
  family: string,
  text: string,
): unknown {
  if (text === '' || text.includes('\u0000')) return undefined
  const type = (column.type ?? '').toLowerCase()
  if (column.cast === 'boolean') {
    return { true: true, '1': true, false: false, '0': false }[text]
  }
  if (column.cast !== undefined && column.cast !== 'decimal') {
    throw new ModelError(
      `${binding.columnFrom} is '${binding.column}', a ${column.cast} column of ` +
        `${binding.model.name}: Marg looks models up by an id, a number, a UUID or text. ` +
        'Use another column.',
    )
  }
  if (/int|serial/.test(type) && !/point|interval/.test(type)) {
    if (!/^-?\d+$/.test(text)) return undefined
    const number = Number(text)
    if (!Number.isSafeInteger(number)) return undefined
    // PostgreSQL fails on a number too big for the column.
    const limit = family === 'pgsql' ? { int2: 2 ** 15, int4: 2 ** 31 }[type] : undefined
    if (limit !== undefined && (number >= limit || number < -limit)) return undefined
    return number
  }
  if (column.cast === 'decimal' || /numeric|decimal|real|float|double/.test(type)) {
    return /^-?\d+(\.\d+)?$/.test(text) && Number.isFinite(Number(text)) ? text : undefined
  }
  if (type === 'uuid') {
    return /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(text)
      ? text
      : undefined
  }
  if (family === 'pgsql' && !pgsqlText.has(type)) {
    throw new ModelError(
      `${binding.columnFrom} is '${binding.column}', a ${type} column of ${binding.model.name}: ` +
        'Marg looks models up by an id, a number, a UUID or text. Use another column.',
    )
  }
  return text
}

/** `PostController.show (GET /api/posts/:post)` */
function describeRoute(route: RouteDefinition) {
  return `${route.controller.name}.${route.action} (${route.method} ${route.path}, routes/${route.file ?? 'api'}.ts)`
}

function upperFirst(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1)
}
