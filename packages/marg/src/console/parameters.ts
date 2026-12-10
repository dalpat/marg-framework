/**
 * The typed builders for a command's input: `option.number().default(30)`,
 * `argument.string().required()`. Each one knows the type of the value it gives, so `handle()`
 * gets typed input.
 */

/** The kinds of values a command can take. */
export type ParameterKind = 'string' | 'number' | 'boolean' | 'list'

/** What a parameter holds. @internal */
export interface ParameterSettings {
  readonly kind: ParameterKind
  readonly required: boolean
  readonly defaultValue: unknown
  readonly hasDefault: boolean
  readonly description: string | undefined
  /** One letter: `-d` for `--days`. Options only. */
  readonly short: string | undefined
}

/** Marks a parameter with the type it gives (for the types; nothing is stored under it). */
declare const valueType: unique symbol

const settingsKey = Symbol.for('marg.console.parameter')

/** An argument or an option, and the type of the value `handle()` gets for it. */
export abstract class Parameter<Value> {
  declare readonly [valueType]: Value
  /** @internal */
  readonly [settingsKey]: ParameterSettings

  /** @internal */
  constructor(settings: ParameterSettings) {
    this[settingsKey] = settings
  }

  /** @internal */
  protected with(changes: Partial<ParameterSettings>): ParameterSettings {
    return { ...this[settingsKey], ...changes }
  }
}

/** The settings of a parameter. @internal */
export function settingsOf(parameter: Parameter<unknown>): ParameterSettings {
  return parameter[settingsKey]
}

/** The value `handle()` gets for a parameter: `ValueOf<typeof days>` is `number`. */
export type ValueOf<P> = P extends Parameter<infer Value> ? Value : never

// ----- Options -----

/** An option: `--days=30`. Without `required()` or `default()`, it may be `undefined`. */
export class Option<Value, Item> extends Parameter<Value> {
  /** The option must be given: `marg posts:prune` without `--days` is an error. */
  required(): Option<Exclude<Value, undefined>, Item> {
    return new Option(this.with({ required: true }))
  }

  /** The value when the option is not given. */
  default(value: Item): Option<Exclude<Value, undefined>, Item> {
    return new Option(this.with({ defaultValue: value, hasDefault: true }))
  }

  /** A short text for `--help`. */
  description(text: string): Option<Value, Item> {
    return new Option(this.with({ description: text }))
  }

  /** A one-letter name: `option.number().short('d')` takes `-d 30` too. */
  short(letter: string): Option<Value, Item> {
    if (!/^[a-zA-Z]$/.test(letter) || letter === 'n' || letter === 'h') {
      throw new Error(
        `'${letter}' cannot be a short option name. Use one letter (not n or h: marg uses them).`,
      )
    }
    return new Option(this.with({ short: letter }))
  }
}

function newOption(kind: ParameterKind, defaultValue: unknown, hasDefault: boolean) {
  return {
    kind,
    required: false,
    defaultValue,
    hasDefault,
    description: undefined,
    short: undefined,
  } satisfies ParameterSettings
}

/**
 * The options of a command (`--name=value`). The key is the name in camelCase; on the command
 * line it is kebab-case: `dryRun` is `--dry-run`.
 *
 * ```ts
 * options: {
 *   days: option.number().default(30).description('Keep posts this many days'),
 *   dryRun: option.boolean(),
 *   tag: option.list(), // --tag=a --tag=b
 * }
 * ```
 */
export const option = {
  /** Text: `--queue=emails`. */
  string: (): Option<string | undefined, string> =>
    new Option(newOption('string', undefined, false)),
  /** A number: `--days=30` (`--days=abc` is an error). */
  number: (): Option<number | undefined, number> =>
    new Option(newOption('number', undefined, false)),
  /** On or off: `--force` is true, no `--force` is false (`--no-force` is false too). */
  boolean: (): Option<boolean, boolean> => new Option(newOption('boolean', false, true)),
  /** Many values: `--tag=a --tag=b` (or `--tag=a,b`) is `['a', 'b']`; none is `[]`. */
  list: (): Option<string[], string[]> => new Option(newOption('list', [], true)),
} as const

// ----- Arguments -----

/** An argument: `marg users:show 42`. Without `required()` or `default()`, it may be `undefined`. */
export class Argument<Value, Item> extends Parameter<Value> {
  /** The argument must be given. */
  required(): Argument<Exclude<Value, undefined>, Item> {
    return new Argument(this.with({ required: true }))
  }

  /** The value when the argument is not given. */
  default(value: Item): Argument<Exclude<Value, undefined>, Item> {
    return new Argument(this.with({ defaultValue: value, hasDefault: true }))
  }

  /** A short text for `--help`. */
  description(text: string): Argument<Value, Item> {
    return new Argument(this.with({ description: text }))
  }
}

/**
 * The arguments of a command, in order: `marg mail:send 42 hello` gives the first argument 42
 * and the second 'hello'. A `list()` argument takes the rest, so it comes last.
 *
 * ```ts
 * arguments: { user: argument.number().required(), message: argument.string() }
 * ```
 */
export const argument = {
  /** Text. */
  string: (): Argument<string | undefined, string> =>
    new Argument(newOption('string', undefined, false)),
  /** A number (`abc` is an error). */
  number: (): Argument<number | undefined, number> =>
    new Argument(newOption('number', undefined, false)),
  /** Every argument that is left: `marg posts:tag 1 2 3` is `['1', '2', '3']`; none is `[]`. */
  list: (): Argument<string[], string[]> => new Argument(newOption('list', [], true)),
} as const
