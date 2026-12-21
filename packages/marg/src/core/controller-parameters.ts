import type { Type } from '@nestjs/common'
import { FormRequest } from '../http/form-request.js'
import type { RouteDefinition } from '../http/route.js'
import { pathParameters } from '../http/route-url.js'
import { isModelClass } from '../orm/model-meta.js'
import { hasParameterDecorator } from './form-requests.js'
import type { MethodParameter, PreparedInjection } from './injection.js'
import type { NeededType } from './injection-list.js'
import { writtenMethod } from './nest-routes.js'

/** What `checkControllerParameters` found. */
export interface ControllerParameterProblems {
  /** Parameters nothing fills: the app must not start. */
  readonly problems: readonly string[]
  /** Methods Marg can't read (a class outside `src/`) that seem to have one. */
  readonly warnings: readonly string[]
}

/** The routes that use one controller method. */
interface RoutedMethod {
  readonly controller: Type
  readonly action: string
  readonly routes: readonly RouteDefinition[]
}

/**
 * Finds the parameters of controller methods that nothing fills, so they would silently be
 * `undefined` in every request: `store(input: PostInput)` with an interface, `show(id: string)`
 * without `@Param()`, a service that belongs in the constructor.
 *
 * Only methods that a route file uses are checked. Controllers with Nest's own decorators
 * (`@Controller()`, `@Get()`) follow Nest's rules, and Nest allows such a parameter. These are
 * fine too: a parameter with any decorator, one that may be missing (`page?: string`,
 * `page = '1'`, `page: string | undefined`), and a method that a decorator replaced (that code
 * decides what the method gets).
 */
export async function checkControllerParameters(
  routes: readonly RouteDefinition[],
  injection: Pick<PreparedInjection, 'methodParameters'> & {
    /** A class from a package, or `undefined` when it is not a class. */
    loadPackageClass(specifier: string, exportName: string): Promise<unknown>
  },
): Promise<ControllerParameterProblems> {
  const problems = new Set<string>()
  const warnings = new Set<string>()
  for (const method of routedMethods(routes)) {
    const { controller, action } = method
    const running: unknown = writtenMethod(controller.prototype[action])
    if (typeof running !== 'function' || !isAsWritten(running, action)) continue

    const parameters = await injection.methodParameters(controller, action)
    if (parameters === undefined) {
      const unfilled = Array.from({ length: running.length }, (_, index) => index).filter(
        (index) => !hasParameterDecorator(controller, action, index),
      )
      // It might be a request class: skipping it would skip its checks. So the app stops.
      if (unfilled.length > 0) {
        problems.add(
          `${controller.name}.${action}: Marg cannot read its parameters, and no Nest decorator ` +
            `fills number ${unfilled.map((index) => index + 1).join(', ')}: it would be undefined. ` +
            'Export the class from a file in src/, or give the parameter a Nest decorator.',
        )
      }
      continue
    }
    for (const [index, parameter] of parameters.entries()) {
      const { needs } = parameter
      if (needs === undefined) continue
      if (parameter.type?.prototype instanceof FormRequest) continue
      if (hasParameterDecorator(controller, action, index)) continue
      // `show(post: Post)` on /posts/:post: route model binding fills it.
      if (isModelClass(parameter.type)) {
        const without = method.routes.find(
          (route) => !allParameters(route).includes(parameter.name),
        )
        if (without === undefined) continue
        problems.add(
          `${parameter.where}, parameter '${parameter.name}': ${unboundModel(parameter, without)}`,
        )
        continue
      }
      // A service from a package, like Nest's `ModuleRef` (`FormRequest` itself is no service).
      const found =
        needs.package === undefined
          ? undefined
          : await injection.loadPackageClass(needs.package, needs.exportName ?? '')
      const isClass = found !== undefined && found !== FormRequest
      const explained = explain(parameter, isClass ? { ...needs, kind: 'class' } : needs, method)
      problems.add(`${parameter.where}, parameter '${parameter.name}': ${explained}`)
    }
  }
  return { problems: [...problems], warnings: [...warnings] }
}

function routedMethods(routes: readonly RouteDefinition[]) {
  const methods: (RoutedMethod & { readonly routes: RouteDefinition[] })[] = []
  for (const route of routes) {
    const known = methods.find(
      ({ controller, action }) => controller === route.controller && action === route.action,
    )
    if (known !== undefined) known.routes.push(route)
    else
      methods.push({ controller: route.controller as Type, action: route.action, routes: [route] })
  }
  return methods
}

/**
 * True when the method is still the one the class body has. A method decorator may put another
 * function in its place, which calls the method with arguments of its own.
 */
function isAsWritten(method: object, name: string) {
  const written = /^(?:async\b\s*)?\*?\s*(?:'([^']*)'|"([^"]*)"|([^\s'"([]+))\s*\(/.exec(
    Function.prototype.toString.call(method),
  )
  return (written?.[1] ?? written?.[2] ?? written?.[3]) === name
}

/** Why nothing fills the parameter, and what to write instead. */
function explain(parameter: MethodParameter, { kind, text }: NeededType, method: RoutedMethod) {
  const type = `\`${text}\``
  switch (kind) {
    case 'interface':
      return `${type} is an interface, so Marg can't fill it. ${useForInput(method)}`
    case 'type alias':
      return `${type} is a type alias, so Marg can't fill it. ${useForInput(method)}`
    case 'object type':
      return `${type} is an object type, so Marg can't fill it. ${useForInput(method)}`
    case 'no type':
      return (
        "it has no type, so Marg can't fill it. " +
        (routeParameters(method).includes(parameter.name)
          ? useForValue(parameter.name, text, method)
          : useForInput(method))
      )
    case 'value':
      return (
        `${type} does not say where the value comes from, so Marg can't fill it. ` +
        useForValue(parameter.name, text, method)
      )
    case 'class that is not exported':
      return (
        `${type} is a class in this file, but it is not exported. ` +
        `Add \`export\` in front of \`class ${text}\`.`
      )
    case 'class': {
      return (
        `${type} is a class, but not a request class, so Marg can't fill it. ` +
        `A service goes in the constructor: \`constructor(private ${parameter.name}: ${text}) {}\`. ` +
        `For input: ${lowerFirst(useForInput(method))}`
      )
    }
    case 'other':
      return `${type} is not a request class of your app, so Marg can't fill it. ${useForOther(text, method)}`
  }
}

/** A route's parameters, also those in optional parts (`{/:page}`). */
function allParameters(route: RouteDefinition) {
  const { parameters, optional } = pathParameters(route.path)
  return [...parameters, ...optional]
}

/**
 * A model-typed parameter whose name the route's path does not have, so route model binding
 * can't fill it (like the check of `@Param()` names).
 */
function unboundModel(parameter: MethodParameter, route: RouteDefinition) {
  const model = parameter.type?.name ?? 'the model'
  const has = allParameters(route)
  const start = `\`${model}\` is a model, so Marg binds it from the route parameter of the same name, but `
  const stripped = parameter.name.replace(/^_+/, '')
  if (stripped !== parameter.name && has.includes(stripped)) {
    return (
      `${start}the route ${route.method} ${route.path} has no :${parameter.name} (the _ is part ` +
      `of the name). Name it \`${stripped}: ${model}\`, or leave it out: Marg checks ` +
      `:${stripped} on a nested route anyway.`
    )
  }
  // The route parameter named like the model (`thread` for Thread), else the last one.
  const named = model.charAt(0).toLowerCase() + model.slice(1)
  const suggested = has.includes(named) ? named : has.at(-1)
  return (
    `${start}the route ${route.method} ${route.path} has no :${parameter.name}. ` +
    (has.length === 0
      ? `It has no parameters. Add :${parameter.name} to the path, or remove the parameter.`
      : `It has: ${has.join(', ')}. Name the parameter \`${suggested}: ${model}\`, or rename the ` +
        `route parameter to :${parameter.name}` +
        (route.resource === undefined ? '.' : ' (for a resource: `.parameters()`).'))
  )
}

const requestClass = 'a request class (`marg make:request`)'

/** True when one of the routes sends a body (`POST`, `PUT`, `PATCH`). */
function hasBody({ routes }: RoutedMethod) {
  return routes.some((route) => route.method !== 'GET' && route.method !== 'DELETE')
}

/** For the whole input of a request. */
function useForInput(method: RoutedMethod) {
  return `Use ${requestClass}, or Nest's \`${hasBody(method) ? '@Body()' : '@Query()'}\`.`
}

/** For one value: `id: string`. */
function useForValue(name: string, type: string, method: RoutedMethod) {
  // Route parameters and the query string are text, so a number needs a pipe.
  const pipe = { number: ', ParseIntPipe', boolean: ', ParseBoolPipe' }[type] ?? ''
  const inRoute = routeParameters(method)
  if (inRoute.includes(name)) return `Use Nest's \`@Param('${name}'${pipe})\`.`
  const other = hasBody(method)
    ? `${requestClass} or Nest's \`@Body('${name}')\``
    : `Nest's \`@Query('${name}'${pipe})\``
  if (inRoute.length === 0) return `Use ${other}.`
  const choices = inRoute.map((parameter) => `\`@Param('${parameter}'${pipe})\``).join(' or ')
  return `Use Nest's ${choices} for a part of the path, or ${other}.`
}

/** Express's objects have their own Nest decorators. */
function useForOther(type: string, method: RoutedMethod) {
  const nest = { Request: '@Req()', Response: '@Res()', NextFunction: '@Next()' }[type]
  if (nest === undefined) return useForInput(method)
  return type === 'Request'
    ? `Use ${requestClass}, or Nest's \`${nest}\` for Express's request.`
    : `Use Nest's \`${nest}\`.`
}

/** The parameters in the paths: `post` for `/posts/:post`. */
function routeParameters({ routes }: RoutedMethod) {
  return [
    ...new Set(
      routes.flatMap((route) => [...route.path.matchAll(/:(\w+)/g)].map((match) => match[1] ?? '')),
    ),
  ]
}

function lowerFirst(text: string) {
  return text.charAt(0).toLowerCase() + text.slice(1)
}
