import { type CommandDefinition, kebabCase } from './command.js'
import { type ParameterSettings, settingsOf } from './parameters.js'

/** Bad input on the command line (exit code 2, like Laravel Go and most CLIs). */
export class CommandInputError extends Error {
  override readonly name = 'CommandInputError'
}

/** The command line, read: the typed input, and the options every command has. */
export interface ParsedInput {
  readonly input: Record<string, unknown>
  /** `-n` / `--no-interaction`: no questions; prompts take their default. */
  readonly noInteraction: boolean
  /** `-h` / `--help`. */
  readonly help: boolean
}

interface OptionEntry {
  readonly key: string
  readonly flag: string
  readonly settings: ParameterSettings
}

/**
 * Reads `args` (what follows the command name) for a command: arguments in order, options as
 * `--name=value`, `--name value`, `-x value`, `-x=value`, booleans as `--force` / `--no-force`
 * (and `-abc` for several one-letter booleans). `--` ends the options. Values are checked and
 * converted (numbers), required ones must be there, defaults fill the rest.
 */
export function parseInput(definition: CommandDefinition, args: readonly string[]): ParsedInput {
  const { settings } = definition
  const options = Object.entries(settings.options ?? {}).map(
    ([key, value]): OptionEntry => ({ key, flag: kebabCase(key), settings: settingsOf(value) }),
  )
  const byFlag = new Map(options.map((entry) => [entry.flag, entry]))
  const byShort = new Map(
    options.flatMap((entry) =>
      entry.settings.short === undefined ? [] : [[entry.settings.short, entry] as const],
    ),
  )
  const given = new Map<string, string[]>()
  const positional: string[] = []
  let noInteraction = false
  let help = false
  let optionsEnded = false

  const give = (entry: OptionEntry, value: string) => {
    given.set(entry.key, [...(given.get(entry.key) ?? []), value])
  }

  for (let index = 0; index < args.length; index++) {
    const arg = args[index] as string
    if (optionsEnded || arg === '-' || !arg.startsWith('-')) {
      positional.push(arg)
      continue
    }
    if (arg === '--') {
      optionsEnded = true
      continue
    }
    const takeValue = (entry: OptionEntry, written: string, inline: string | undefined) => {
      if (inline !== undefined) return give(entry, inline)
      const next = args[index + 1]
      if (next === undefined || (next.startsWith('-') && next !== '-')) {
        throw new CommandInputError(`The option ${written} needs a value, like ${written}=…`)
      }
      index++
      give(entry, next)
    }

    if (arg.startsWith('--')) {
      const [name = '', ...valueParts] = arg.slice(2).split('=')
      const inline = valueParts.length > 0 ? valueParts.join('=') : undefined
      if (name === 'help') {
        help = true
        continue
      }
      if (name === 'no-interaction') {
        noInteraction = true
        continue
      }
      const entry = byFlag.get(name)
      if (entry?.settings.kind === 'boolean') {
        give(entry, inline ?? 'true')
        continue
      }
      const negated = name.startsWith('no-') ? byFlag.get(name.slice(3)) : undefined
      if (negated?.settings.kind === 'boolean' && inline === undefined) {
        give(negated, 'false')
        continue
      }
      if (entry === undefined) throw unknownOption(`--${name}`, options)
      takeValue(entry, `--${name}`, inline)
      continue
    }

    // Short options: -d 30, -d=30, -d30 (a value option), -fv (booleans).
    const body = arg.slice(1)
    for (let position = 0; position < body.length; position++) {
      const letter = body[position] as string
      if (letter === 'h') {
        help = true
        continue
      }
      if (letter === 'n') {
        noInteraction = true
        continue
      }
      const entry = byShort.get(letter)
      if (entry === undefined) throw unknownOption(`-${letter}`, options)
      if (entry.settings.kind === 'boolean') {
        give(entry, 'true')
        continue
      }
      const rest = body.slice(position + 1)
      takeValue(entry, `-${letter}`, rest === '' ? undefined : rest.replace(/^=/, ''))
      break
    }
  }

  if (help) return { input: {}, noInteraction, help }

  const input: Record<string, unknown> = {}
  for (const entry of options) {
    input[entry.key] = optionValue(entry, given.get(entry.key))
  }
  const argumentEntries = Object.entries(settings.arguments ?? {})
  for (const [key, value] of argumentEntries) {
    const argumentSettings = settingsOf(value)
    if (argumentSettings.kind === 'list') {
      const rest = positional.splice(0)
      if (rest.length === 0 && argumentSettings.required) {
        throw new CommandInputError(`The argument <${key}> is required (one value or more).`)
      }
      input[key] = rest.length === 0 ? argumentSettings.defaultValue : rest
      continue
    }
    const raw = positional.shift()
    if (raw === undefined) {
      if (argumentSettings.required) {
        throw new CommandInputError(`The argument <${key}> is required.`)
      }
      input[key] = argumentSettings.defaultValue
      continue
    }
    input[key] = convert(raw, argumentSettings, `The argument <${key}>`)
  }
  if (positional.length > 0) {
    const names = argumentEntries.map(([key]) => `<${key}>`)
    throw new CommandInputError(
      names.length === 0
        ? `${definition.name} takes no arguments, but got: ${positional.join(' ')}`
        : `Too many arguments: ${positional.join(' ')} (${definition.name} takes ${names.join(' ')})`,
    )
  }
  return { input, noInteraction, help }
}

function optionValue(entry: OptionEntry, values: readonly string[] | undefined) {
  const { settings, flag } = entry
  if (values === undefined || values.length === 0) {
    if (settings.required) throw new CommandInputError(`The option --${flag} is required.`)
    return settings.defaultValue
  }
  if (settings.kind === 'list') {
    return values.flatMap((value) => value.split(',')).filter((value) => value !== '')
  }
  // A boolean may be switched on and off again: the last one counts.
  if (settings.kind === 'boolean')
    return convert(values.at(-1) as string, settings, `The option --${flag}`)
  if (values.length > 1) {
    throw new CommandInputError(`The option --${flag} was given more than once.`)
  }
  return convert(values[0] as string, settings, `The option --${flag}`)
}

function convert(raw: string, settings: ParameterSettings, what: string) {
  switch (settings.kind) {
    case 'number': {
      const value = Number(raw)
      if (raw.trim() === '' || !Number.isFinite(value)) {
        throw new CommandInputError(`${what} must be a number, got '${raw}'.`)
      }
      return value
    }
    case 'boolean': {
      const value = raw.toLowerCase()
      if (['true', '1', 'yes'].includes(value)) return true
      if (['false', '0', 'no'].includes(value)) return false
      throw new CommandInputError(`${what} is on or off: leave out the value, or use true / false.`)
    }
    default:
      return raw
  }
}

function unknownOption(written: string, options: readonly OptionEntry[]) {
  const known = options.map((entry) => `--${entry.flag}`)
  return new CommandInputError(
    known.length === 0
      ? `Unknown option ${written}: this command has no options.`
      : `Unknown option ${written}. Options: ${known.join(', ')}`,
  )
}
