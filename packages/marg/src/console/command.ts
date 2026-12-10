import type { Console } from './console.js'
import { type Parameter, settingsOf, type ValueOf } from './parameters.js'

/** The arguments of a command: name → `argument.…()`. */
export type CommandArguments = Readonly<Record<string, Parameter<unknown>>>

/** The options of a command: name → `option.…()`. */
export type CommandOptions = Readonly<Record<string, Parameter<unknown>>>

/** Services a command gets from the app (constructor injection works for them): name → class. */
export type CommandServices = Readonly<Record<string, abstract new (...args: never[]) => object>>

type Simplify<T> = { [K in keyof T]: T[K] } & {}

/** What `handle()` gets first: every argument and option, typed. */
export type CommandInput<A extends CommandArguments, O extends CommandOptions> = Simplify<
  { -readonly [K in keyof A]: ValueOf<A[K]> } & { -readonly [K in keyof O]: ValueOf<O[K]> }
>

/** What `handle()` gets third: an instance of each class in `inject`. */
export type InjectedServices<S extends CommandServices> = {
  readonly [K in keyof S]: InstanceType<S[K]>
}

/**
 * The exit code `handle()` may return: a number, or nothing (`undefined`: exit code 0). A thrown
 * error is exit code 1.
 */
export type CommandResult = number | undefined

/** How a command is written: see `command()`. */
export interface CommandSettings<
  A extends CommandArguments,
  O extends CommandOptions,
  S extends CommandServices,
> {
  /** One line for `marg list` and `--help`. */
  readonly description?: string
  /** Values given in order: `marg users:show 42`. */
  readonly arguments?: A
  /** Named values: `--days=30`. */
  readonly options?: O
  /** App services for `handle()`'s third parameter, made by Nest (constructor injection works). */
  readonly inject?: S
  /** Does the work. The app is running: models, `DB`, `Config`, `Cache` and `Log` work. */
  handle(
    input: CommandInput<A, O>,
    console: Console,
    services: InjectedServices<S>,
    // biome-ignore lint/suspicious/noConfusingVoidType: an async handle() may end without a return.
  ): void | CommandResult | Promise<void | CommandResult>
}

const commandMark = Symbol.for('marg.console.command')

/** A command, made by `command()`. */
export interface CommandDefinition {
  readonly [commandMark]: true
  /** Like `posts:prune`. */
  readonly name: string
  readonly description: string
  /** @internal */
  readonly settings: CommandSettings<CommandArguments, CommandOptions, CommandServices>
}

/** True when `value` is a command made by `command()`. @internal */
export function isCommand(value: unknown): value is CommandDefinition {
  return typeof value === 'object' && value !== null && commandMark in value
}

/** Command names: lowercase words with `-`, groups with `:` (`posts:prune`, `mail:send-welcome`). */
const namePattern = /^[a-z][a-z0-9-]*(:[a-z0-9][a-z0-9-]*)*$/

/**
 * Makes a command. Put it in `src/console/` as the file's default export: Marg finds it, so
 * `marg posts:prune --days=90` runs it. No list to add it to.
 *
 * ```ts
 * // src/console/PrunePosts.ts
 * import { command, option } from 'marg/console'
 *
 * export default command('posts:prune', {
 *   description: 'Delete old drafts',
 *   options: { days: option.number().default(30) },
 *   async handle({ days }, console) {
 *     const count = await Post.query().where('createdAt', '<', daysAgo(days)).delete()
 *     console.success(`Deleted ${count} drafts`)
 *   },
 * })
 * ```
 */
export function command<
  const A extends CommandArguments = Record<never, never>,
  const O extends CommandOptions = Record<never, never>,
  const S extends CommandServices = Record<never, never>,
>(name: string, settings: CommandSettings<A, O, S>): CommandDefinition {
  if (!namePattern.test(name)) {
    throw new Error(
      `'${name}' cannot be a command name. Use lowercase words, with ':' between the group and ` +
        "the action, like 'posts:prune'.",
    )
  }
  checkParameters(name, settings)
  return {
    [commandMark]: true,
    name,
    description: settings.description ?? '',
    settings: settings as unknown as CommandDefinition['settings'],
  }
}

function checkParameters(
  name: string,
  settings: CommandSettings<CommandArguments, CommandOptions, CommandServices>,
) {
  const argumentNames = Object.keys(settings.arguments ?? {})
  const optionNames = Object.keys(settings.options ?? {})
  for (const both of argumentNames.filter((key) => optionNames.includes(key))) {
    throw new Error(`${name}: '${both}' is both an argument and an option. Rename one of them.`)
  }
  const argumentSettings = Object.values(settings.arguments ?? {}).map(settingsOf)
  argumentSettings.forEach((argument, index) => {
    if (argument.kind === 'list' && index < argumentSettings.length - 1) {
      throw new Error(`${name}: a list() argument takes every value left, so it must come last.`)
    }
    const earlierOptional = argumentSettings
      .slice(0, index)
      .some((earlier) => !earlier.required && earlier.kind !== 'list')
    if (argument.required && earlierOptional) {
      throw new Error(`${name}: a required argument cannot come after an optional one.`)
    }
  })
  const shorts = new Map<string, string>()
  for (const [key, value] of Object.entries(settings.options ?? {})) {
    if (['help', 'noInteraction'].includes(key)) {
      throw new Error(`${name}: '--${kebabCase(key)}' is an option of every command. Rename it.`)
    }
    const { short } = settingsOf(value)
    if (short === undefined) continue
    const other = shorts.get(short)
    if (other !== undefined) {
      throw new Error(`${name}: '-${short}' is the short name of both '${other}' and '${key}'.`)
    }
    shorts.set(short, key)
  }
}

/** `dryRun` → `dry-run` (the option's name on the command line). @internal */
export function kebabCase(name: string) {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
}
