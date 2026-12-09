import type { ModuleMetadata } from '@nestjs/common'

/** Anything Nest accepts in a module's `imports`: a module class, a dynamic module, … */
export type NestModuleImport = NonNullable<ModuleMetadata['imports']>[number]

export interface AppOptions {
  /**
   * Extra Nest modules for the app, for example `GraphQLModule.forRoot({ … })`.
   * They work next to the module Marg builds from your controllers.
   */
  readonly imports?: readonly NestModuleImport[]
}

const margApp = Symbol.for('marg.app')

/** The description of an app, made by `createApp()` in `bootstrap/app.ts`. */
export interface MargApp {
  readonly [margApp]: true
  readonly options: AppOptions
}

/**
 * Describes the app. `bootstrap/app.ts` exports the result, and `marg serve` starts it.
 *
 * ```ts
 * // bootstrap/app.ts
 * import { createApp } from 'marg/core'
 *
 * export default createApp()
 * ```
 */
export function createApp(options: AppOptions = {}): MargApp {
  return { [margApp]: true, options }
}

export function isMargApp(value: unknown): value is MargApp {
  return typeof value === 'object' && value !== null && margApp in value
}
