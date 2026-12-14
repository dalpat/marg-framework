/** marg/console: your own `marg` commands (`src/console/`), with typed arguments and options. */
// First, before anything that imports Nest: a linked Marg uses the app's packages.
import '../core/app-packages.js'
import 'reflect-metadata'

export type {
  CommandArguments,
  CommandDefinition,
  CommandInput,
  CommandOptions,
  CommandResult,
  CommandServices,
  CommandSettings,
  InjectedServices,
} from './command.js'
export { command } from './command.js'
export type { AskOptions } from './console.js'
export { Console, NoAnswerError } from './console.js'
export type { ParameterKind, ValueOf } from './parameters.js'
export { Argument, argument, Option, option, Parameter } from './parameters.js'
export { CommandInputError } from './parse.js'
