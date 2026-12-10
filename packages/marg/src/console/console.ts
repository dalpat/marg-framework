import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'

/** Where a command reads and writes. Tests give their own. @internal */
export interface ConsoleStreams {
  readonly stdout: NodeJS.WritableStream & { isTTY?: boolean }
  readonly stderr: NodeJS.WritableStream & { isTTY?: boolean }
  readonly stdin: NodeJS.ReadableStream & { isTTY?: boolean }
}

/** The answer to a question was needed, but questions are off (`-n`, or no terminal). */
export class NoAnswerError extends Error {
  override readonly name = 'NoAnswerError'
}

export interface AskOptions {
  /** The answer when the user just presses Enter (and with `-n`). */
  readonly default?: string
  /** Checks the answer: return a message to ask again, or nothing when it is fine. */
  readonly validate?: (answer: string) => string | undefined
}

const colors = {
  green: [32, 39],
  yellow: [33, 39],
  red: [31, 39],
  blue: [34, 39],
  gray: [90, 39],
  bold: [1, 22],
} as const

/**
 * What a command's `handle()` gets second: output and questions, like Laravel's command helpers.
 *
 * - `info`, `success`, `line`, `newLine` and `table` write to stdout; `warn` and `error` to
 *   stderr (like Node's own `console`), so a script can pipe the output.
 * - `ask`, `secret`, `confirm` and `choice` ask on the terminal. With `-n` (`--no-interaction`)
 *   or without a terminal, they take their default; a question with no default then stops the
 *   command with a clear message.
 */
export class Console {
  /** @internal */
  constructor(
    private readonly streams: ConsoleStreams,
    /** `-n`: no questions. */
    readonly noInteraction: boolean,
  ) {}

  /** True when questions are asked (a terminal, and no `-n`). */
  get interactive(): boolean {
    return !this.noInteraction && this.streams.stdin.isTTY === true
  }

  // ----- Output -----

  /** A message (blue on a terminal). */
  info(message: string): void {
    this.write('stdout', this.color('blue', message))
  }

  /** Something worked (green on a terminal). */
  success(message: string): void {
    this.write('stdout', this.color('green', message))
  }

  /** A warning, on stderr (yellow on a terminal). */
  warn(message: string): void {
    this.write('stderr', this.color('yellow', message))
  }

  /** An error, on stderr (red on a terminal). Return 1 after it to fail the command. */
  error(message: string): void {
    this.write('stderr', this.color('red', message))
  }

  /** Plain text. */
  line(message = ''): void {
    this.write('stdout', message)
  }

  /** Empty lines (one by default). */
  newLine(count = 1): void {
    for (let index = 0; index < count; index++) this.write('stdout', '')
  }

  /**
   * A table: `console.table(['Id', 'Title'], posts.map((post) => [post.id, post.title]))`.
   * Values are shown as text (`null` and `undefined` as empty).
   */
  table(headers: readonly string[], rows: readonly (readonly unknown[])[]): void {
    for (const line of renderTable(headers, rows, (text) => this.color('bold', text))) {
      this.write('stdout', line)
    }
  }

  // ----- Questions -----

  /** Asks for text. With `-n` it gives the default (no default: the command stops). */
  async ask(question: string, options: AskOptions = {}): Promise<string> {
    if (!this.interactive) return this.defaultFor(question, options.default)
    for (;;) {
      const hint = options.default === undefined ? '' : ` [${options.default}]`
      const answer = (await this.prompt(`${question}${hint}: `, false)).trim()
      const value = answer === '' ? (options.default ?? '') : answer
      const problem = value === '' ? 'Please give an answer.' : options.validate?.(value)
      if (problem === undefined) return value
      this.error(problem)
    }
  }

  /** Asks for text without showing what is typed (a password, a key). */
  async secret(question: string): Promise<string> {
    if (!this.interactive) return this.defaultFor(question, undefined)
    for (;;) {
      const answer = await this.prompt(`${question}: `, true)
      if (answer !== '') return answer
      this.error('Please give an answer.')
    }
  }

  /** Asks yes or no. With `-n` it gives the default (no, unless given). */
  async confirm(question: string, defaultAnswer = false): Promise<boolean> {
    if (!this.interactive) return defaultAnswer
    for (;;) {
      const hint = defaultAnswer ? 'yes' : 'no'
      const answer = (await this.prompt(`${question} (yes/no) [${hint}]: `, false))
        .trim()
        .toLowerCase()
      if (answer === '') return defaultAnswer
      if (['y', 'yes'].includes(answer)) return true
      if (['n', 'no'].includes(answer)) return false
      this.error('Please answer yes or no.')
    }
  }

  /**
   * Asks to pick one: `await console.choice('Which store?', ['database', 'redis'], 'database')`.
   * The user types the choice or its number. With `-n` it gives the default.
   */
  async choice<const Choice extends string>(
    question: string,
    choices: readonly Choice[],
    defaultChoice?: NoInfer<Choice>,
  ): Promise<Choice> {
    if (!this.interactive) return this.defaultFor(question, defaultChoice) as Choice
    for (;;) {
      this.write('stdout', question + (defaultChoice === undefined ? '' : ` [${defaultChoice}]`))
      choices.forEach((choice, index) => {
        this.write('stdout', `  [${index + 1}] ${choice}`)
      })
      const answer = (await this.prompt('> ', false)).trim()
      if (answer === '' && defaultChoice !== undefined) return defaultChoice
      const byNumber = /^\d+$/.test(answer) ? choices[Number(answer) - 1] : undefined
      const picked = byNumber ?? choices.find((choice) => choice === answer)
      if (picked !== undefined) return picked
      this.error(`Please pick one of: ${choices.join(', ')}.`)
    }
  }

  // ----- Inside -----

  private defaultFor(question: string, value: string | undefined): string {
    if (value !== undefined) return value
    throw new NoAnswerError(
      `The command asks "${question}", but questions are off (-n, or no terminal) and it has no ` +
        'default. Run it in a terminal without -n, or give the value as an option.',
    )
  }

  private async prompt(question: string, hidden: boolean): Promise<string> {
    const output = this.streams.stdout
    let muted = false
    // A secret: write the question, then hide what is typed.
    const shown = new Writable({
      write(chunk, _encoding, done) {
        if (!muted) output.write(chunk)
        done()
      },
    })
    const readline = createInterface({ input: this.streams.stdin, output: shown, terminal: true })
    try {
      const answer = readline.question(question)
      muted = hidden
      const text = await answer
      if (hidden) output.write('\n')
      return text
    } finally {
      readline.close()
    }
  }

  private write(stream: 'stdout' | 'stderr', text: string) {
    this.streams[stream].write(`${text}\n`)
  }

  private color(name: keyof typeof colors, text: string) {
    const stream = name === 'red' || name === 'yellow' ? 'stderr' : 'stdout'
    if (!useColors(this.streams[stream])) return text
    const [open, close] = colors[name]
    return `\u001b[${open}m${text}\u001b[${close}m`
  }
}

/** Colors on a terminal, unless `NO_COLOR` is set (or `FORCE_COLOR` asks for them). @internal */
export function useColors(stream: { isTTY?: boolean }) {
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== '') return false
  const force = process.env.FORCE_COLOR
  if (force !== undefined && force !== '') return force !== '0'
  return stream.isTTY === true
}

/**
 * A table as lines: the header, a line under it, then the rows, in padded columns. @internal
 */
export function renderTable(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
  styleHeader: (text: string) => string = (text) => text,
): string[] {
  const text = (value: unknown) =>
    value === null || value === undefined
      ? ''
      : value instanceof Date
        ? value.toISOString()
        : typeof value === 'object'
          ? JSON.stringify(value)
          : String(value)
  const cells = rows.map((row) => headers.map((_, column) => text(row[column])))
  const widths = headers.map((header, column) =>
    Math.max(
      stripVTControlCharacters(header).length,
      ...cells.map((row) => stripVTControlCharacters(row[column] ?? '').length),
    ),
  )
  const pad = (value: string, column: number) =>
    value + ' '.repeat((widths[column] ?? 0) - stripVTControlCharacters(value).length)
  const join = (values: readonly string[]) =>
    `  ${values.map((value, column) => pad(value, column)).join('  ')}`.trimEnd()
  return [
    styleHeader(join(headers)),
    `  ${widths.map((width) => '-'.repeat(width)).join('  ')}`,
    ...cells.map(join),
  ]
}
