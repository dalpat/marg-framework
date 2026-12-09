import 'reflect-metadata'
import type { ControllerClass } from '../http/route.js'

/**
 * Stops the app with a clear message when a class has constructor parameters but no class
 * decorator.
 *
 * Why: TypeScript only records constructor parameter types (`design:paramtypes`) for classes that
 * have a decorator. Without it, Nest cannot know what to inject and silently passes `undefined`.
 * Marg turns that silent bug into an error at start-up.
 */
export function assertInjectable(classes: readonly ControllerClass[]) {
  for (const target of classes) {
    if (target.length === 0) continue // no constructor parameters: nothing to inject

    const own: unknown[] | undefined = Reflect.getOwnMetadata('design:paramtypes', target)
    if (own !== undefined) continue

    // A class without its own constructor uses its parent's: fine if the parent recorded its types.
    const parent: unknown = Object.getPrototypeOf(target)
    const inherited: unknown[] | undefined =
      typeof parent === 'function' ? Reflect.getMetadata('design:paramtypes', parent) : undefined
    if (inherited !== undefined && inherited.length === target.length) continue

    throw new Error(
      `${target.name} has constructor parameters, so it needs @Injectable() (from '@nestjs/common') ` +
        'above the class. Without it, TypeScript does not record the parameter types, and Nest ' +
        'cannot inject them.',
    )
  }
}
