/** marg/validation: The typed rule builder. */
// First, before anything that imports Nest: a linked Marg uses the app's packages.
import '../core/app-packages.js'

export type {
  AnyRule,
  ArrayRule,
  BooleanRule,
  DateRule,
  EnumRule,
  NumberRule,
  ObjectRule,
  RuleBase,
  RuleKind,
  Rules,
  RuleTypes,
  StringRule,
  UniqueOptions,
  Validated,
  ValueOf,
} from './rules.js'
export { rule } from './rules.js'
export { ValidationException, validate } from './validate.js'
