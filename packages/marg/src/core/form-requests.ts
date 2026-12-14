import {
  createParamDecorator,
  type ExecutionContext,
  type PipeTransform,
  type Type,
} from '@nestjs/common'
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants.js'
import { FormRequest, type FormRequestClass, resolveFormRequest } from '../http/form-request.js'
import type { PreparedInjection } from './injection.js'

/** Gives the pipe the HTTP request (Express's). A Nest parameter decorator, applied by Marg. */
const FormRequestParameter = createParamDecorator((_data: unknown, context: ExecutionContext) =>
  context.switchToHttp().getRequest(),
)

/** A Nest pipe: authorizes and validates the request, then gives the request class. */
class FormRequestPipe implements PipeTransform {
  constructor(private readonly requestClass: FormRequestClass) {}

  transform(request: Parameters<typeof resolveFormRequest>[1]) {
    return resolveFormRequest(this.requestClass, request)
  }
}

/**
 * Controller methods get their request class by the parameter's type, with no decorator:
 * `store(request: StorePostRequest)`. Marg reads the types (from the source, or from the list
 * `marg build` saved) and applies a Nest parameter decorator with a pipe to those parameters,
 * as if the method had it written. Nest then runs it like any pipe, so `@Param()`, `@Query()`,
 * `@Body()`, guards and interceptors keep working next to it.
 *
 * A parameter that already has a Nest decorator (like `@Body()`) is left to Nest.
 */
export async function applyFormRequests(
  controllers: readonly Type[],
  injection: Pick<PreparedInjection, 'methodParameters'>,
) {
  for (const controller of controllers) {
    for (const method of methodNames(controller)) {
      const parameters = await injection.methodParameters(controller, method)
      for (const [index, parameter] of (parameters ?? []).entries()) {
        const type = parameter.type
        if (type === undefined || !(type.prototype instanceof FormRequest)) continue
        if (hasParameterDecorator(controller, method, index)) continue
        if (type.length > 0) {
          throw new Error(
            `${type.name} has constructor parameters, but Marg makes a request class for each ` +
              'request with none. Use facades (like `DB`, `Config`) or a policy instead.',
          )
        }
        FormRequestParameter(new FormRequestPipe(type as unknown as FormRequestClass))(
          controller.prototype,
          method,
          index,
        )
      }
    }
  }
}

/** The method names of a class and its parents (not `constructor`). */
function methodNames(target: Type) {
  const names = new Set<string>()
  for (
    let prototype: object | null = target.prototype;
    prototype !== null && prototype !== Object.prototype;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    for (const name of Object.getOwnPropertyNames(prototype)) {
      if (name === 'constructor') continue
      const descriptor = Object.getOwnPropertyDescriptor(prototype, name)
      if (typeof descriptor?.value === 'function') names.add(name)
    }
  }
  return names
}

/** True when the parameter has a Nest parameter decorator (or Marg's, from an earlier start). */
export function hasParameterDecorator(controller: Type, method: string, index: number) {
  const args: Record<string, unknown> =
    Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, method) ?? {}
  return Object.keys(args).some((key) => key.endsWith(`:${index}`))
}
