import { type CommandDefinition, kebabCase } from './command.js'
import { Console, type ConsoleStreams, NoAnswerError, useColors } from './console.js'
import { settingsOf } from './parameters.js'
import { CommandInputError, parseInput } from './parse.js'

/** The running app, as a command needs it: its services, and how to stop it. @internal */
export interface CommandAppHandle {
  /** The instance Nest made of an `inject` class. */
  get(service: abstract new (...args: never[]) => object): object
  /** Reports an error the command threw (the app's report hooks). */
  report?(error: unknown): Promise<void>
  close(): Promise<void>
}

export interface RunCommandOptions {
  /** Starts the app (without HTTP) for the command, with these classes ready to inject. */
  readonly boot: (
    inject: readonly (abstract new (...args: never[]) => object)[],
  ) => Promise<CommandAppHandle>
  readonly streams?: ConsoleStreams
}

/**
 * Runs a command with the words that follow its name: reads and checks the input (bad input:
 * exit code 2, before the app starts), starts the app, calls `handle()`, stops the app.
 * Returns the exit code: `handle()`'s number, else 0; a thrown error is 1. @internal
 */
export async function runCommand(
  definition: CommandDefinition,
  args: readonly string[],
  options: RunCommandOptions,
): Promise<number> {
  const streams: ConsoleStreams = options.streams ?? process
  const fail = (message: string) => {
    const red = useColors(streams.stderr)
    streams.stderr.write(`${red ? `\u001b[31m${message}\u001b[39m` : message}\n`)
  }

  let parsed: ReturnType<typeof parseInput>
  try {
    parsed = parseInput(definition, args)
  } catch (error) {
    if (!(error instanceof CommandInputError)) throw error
    fail(error.message)
    streams.stderr.write(`Run \`marg ${definition.name} --help\` to see what it takes.\n`)
    return 2
  }
  if (parsed.help) {
    streams.stdout.write(`${commandHelp(definition)}\n`)
    return 0
  }

  const inject = Object.entries(definition.settings.inject ?? {})
  const app = await options.boot(inject.map(([, service]) => service))
  try {
    const services = Object.fromEntries(inject.map(([key, service]) => [key, app.get(service)]))
    const console = new Console(streams, parsed.noInteraction)
    const result = await definition.settings.handle(parsed.input as never, console, services)
    if (result === undefined) return 0
    if (!Number.isInteger(result) || result < 0 || result > 255) {
      fail(`${definition.name}: handle() returned ${String(result)}; return an exit code (0-255).`)
      return 1
    }
    return result
  } catch (error) {
    fail(describeError(error))
    if (!(error instanceof NoAnswerError)) await app.report?.(error)
    return 1
  } finally {
    await app.close()
  }
}

/** A thrown error as a short message, with where it came from (not the whole stack). */
function describeError(error: unknown) {
  if (!(error instanceof Error)) return `Error: ${String(error)}`
  if (error instanceof NoAnswerError) return error.message
  const where = (error.stack ?? '')
    .split('\n')
    .slice(1)
    .map((line) => line.trim())
    .find((line) => line.startsWith('at ') && !/node_modules|node:internal|\(node:/.test(line))
  return `${error.name}: ${error.message}${where === undefined ? '' : `\n  ${where}`}`
}

/** `marg posts:prune --help`. @internal */
export function commandHelp(definition: CommandDefinition): string {
  const { settings } = definition
  const argumentEntries = Object.entries(settings.arguments ?? {})
  const optionEntries = Object.entries(settings.options ?? {})

  const argumentUsage = argumentEntries.map(([key, value]) => {
    const { required, kind } = settingsOf(value)
    const name = `<${key}>${kind === 'list' ? '...' : ''}`
    return required ? name : `[${name}]`
  })
  const lines: string[] = []
  if (definition.description !== '') lines.push(definition.description, '')
  lines.push(
    'Usage:',
    `  marg ${[definition.name, optionEntries.length > 0 ? '[options]' : '', ...argumentUsage]
      .filter((part) => part !== '')
      .join(' ')}`,
  )

  const rows: [string, string][] = []
  if (argumentEntries.length > 0) {
    lines.push('', 'Arguments:')
    const argumentRows = argumentEntries.map(([key, value]): [string, string] => {
      const settings = settingsOf(value)
      return [key, describe(settings.description, settings.kind, settings.defaultValue, settings)]
    })
    lines.push(...columns(argumentRows))
  }
  for (const [key, value] of optionEntries) {
    const settings = settingsOf(value)
    const short = settings.short === undefined ? '    ' : `-${settings.short}, `
    const valueHint =
      settings.kind === 'boolean' ? '' : `=<${settings.kind === 'list' ? 'value' : settings.kind}>`
    rows.push([
      `${short}--${kebabCase(key)}${valueHint}`,
      describe(settings.description, settings.kind, settings.defaultValue, settings),
    ])
  }
  rows.push(['-n, --no-interaction', 'ask no questions (use the defaults)'])
  rows.push(['-h, --help', 'show this help'])
  lines.push('', 'Options:', ...columns(rows))
  return lines.join('\n')
}

function describe(
  description: string | undefined,
  kind: string,
  defaultValue: unknown,
  settings: { required: boolean; hasDefault: boolean },
) {
  const notes: string[] = []
  if (settings.required) notes.push('required')
  if (settings.hasDefault && kind !== 'boolean' && kind !== 'list') {
    notes.push(`default: ${String(defaultValue)}`)
  }
  if (kind === 'list') notes.push('many values')
  const note = notes.length === 0 ? '' : `(${notes.join(', ')})`
  return [description ?? '', note].filter((part) => part !== '').join(' ')
}

function columns(rows: readonly (readonly [string, string])[]) {
  const width = Math.max(...rows.map(([name]) => name.length))
  return rows.map(([name, text]) => `  ${name.padEnd(width)}  ${text}`.trimEnd())
}
