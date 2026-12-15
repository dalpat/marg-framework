import { inspect, styleText } from 'node:util'
import { currentRequest } from '../core/request-context.js'
import { DailyFile } from './daily-file.js'
import { type LogLevel, type LogSettings, logLevels } from './settings.js'

/** The context of a log line: any values, written as JSON. */
export type LogContext = Readonly<Record<string, unknown>>

/** A line that was logged, as `Log.fake()` keeps it. */
export interface LoggedLine {
  readonly level: LogLevel
  /** The message, with `{key}` parts filled in from the context. */
  readonly message: string
  readonly context: LogContext
  /** The id of the request it was logged in (`X-Request-Id`), if any. */
  readonly requestId: string | undefined
}

/** One log line, before it is written. */
interface LogRecord {
  readonly time: Date
  readonly level: LogLevel
  readonly message: string
  /** Who wrote it, when it says (Nest's logger context, like `RoutesResolver`). */
  readonly target: string | undefined
  readonly context: Record<string, unknown>
  readonly request: { id: string; method: string; path: string } | undefined
}

/** Where one channel writes, and whether it may use colours. */
interface Writer {
  write(line: string): void
  readonly colors: NodeJS.WriteStream | undefined
  close?(): Promise<void>
}

/**
 * Context keys whose values are never written: keys that name one of these anywhere, in any case
 * and with or without `_` / `-` (`password_confirmation`, `secret_key`, `privateKey`, `X-Api-Key`).
 */
const secretKeyParts = [
  'password',
  'passwd',
  'passphrase',
  'secret',
  'token',
  'apikey',
  'privatekey',
  'authorization',
  'cookie',
  'credential',
]

/**
 * The app's logger, like Laravel's `Log`. The settings come from `.env` only: `LOG_LEVEL`,
 * `LOG_FORMAT` (`text` or `json`), `LOG_CHANNEL` (`stderr`, `stdout`, `daily`) and
 * `LOG_DAILY_DAYS`. During a request, every line carries the request id, method and path.
 *
 * Marg installs it as Nest's logger too, so `new Logger('X').log(…)` from `@nestjs/common` and
 * Nest's own lines look the same and follow the same settings.
 */
export class LogManager {
  private readonly minimum: number
  private readonly writers: Writer[]
  private readonly sharedContext: Record<string, unknown> = {}
  private readonly listeners = new Set<(line: LoggedLine) => void>()
  /** The lines kept by `fake()`. */
  private faked: LoggedLine[] | undefined

  /** @internal `startApp` makes it from `Config.log`. */
  constructor(
    readonly settings: LogSettings,
    appFolder: string,
  ) {
    this.minimum = logLevels.indexOf(settings.level as LogLevel)
    this.writers = settings.channels.map((channel) => {
      if (channel === 'daily') return new DailyFile(appFolder, settings.dailyDays)
      const stream = channel === 'stdout' ? process.stdout : process.stderr
      return {
        write: (line: string) => stream.write(line),
        colors: settings.format === 'text' ? stream : undefined,
      }
    })
  }

  /** Details for finding a problem. */
  debug(message: string, context?: LogContext): void {
    this.write('debug', message, context)
  }

  /** Something happened: `Log.info('Order placed', { orderId: 42 })`. */
  info(message: string, context?: LogContext): void {
    this.write('info', message, context)
  }

  /** Normal, but worth noting. */
  notice(message: string, context?: LogContext): void {
    this.write('notice', message, context)
  }

  /** Not an error yet, but something to look at. */
  warning(message: string, context?: LogContext): void {
    this.write('warning', message, context)
  }

  /** Something failed: `Log.error('Payment failed', { error })` (an `Error` keeps its stack). */
  error(message: string, context?: LogContext): void {
    this.write('error', message, context)
  }

  /** A part of the app does not work. */
  critical(message: string, context?: LogContext): void {
    this.write('critical', message, context)
  }

  /** Someone must act now. */
  alert(message: string, context?: LogContext): void {
    this.write('alert', message, context)
  }

  /** The app cannot be used. */
  emergency(message: string, context?: LogContext): void {
    this.write('emergency', message, context)
  }

  /** Writes at `level`, like Laravel's `Log::log('info', …)`. */
  log(level: LogLevel, message: string, context?: LogContext): void {
    this.write(level, message, context)
  }

  /**
   * Adds context to every later line of the current request (like Laravel's `withContext`). Outside
   * a request (a command), to every later line of this process.
   *
   * ```ts
   * Log.withContext({ tenant: tenant.id })
   * ```
   */
  withContext(context: LogContext): void {
    Object.assign(currentRequest()?.logContext ?? this.sharedContext, context)
  }

  /** True when lines of `level` are written (`LOG_LEVEL`). */
  isEnabled(level: LogLevel): boolean {
    return this.writers.length > 0 && logLevels.indexOf(level) <= this.minimum
  }

  /**
   * For tests: from now on, every line (of any level) is kept instead of written. Check them with
   * `assertLogged()`, `assertNotLogged()` and `assertNothingLogged()`.
   *
   * ```ts
   * Log.fake()
   * await app.postJson('/api/orders', order)
   * Log.assertLogged('info', 'Order placed')
   * ```
   */
  fake(): void {
    this.faked ??= []
  }

  /** The lines kept since `Log.fake()` (of one level, when given). */
  logged(level?: LogLevel): readonly LoggedLine[] {
    const lines = this.fakedLines('logged')
    return level === undefined ? [...lines] : lines.filter((line) => line.level === level)
  }

  /** Fails unless a line of `level` whose message contains `messagePart` was logged. */
  assertLogged(level: LogLevel, messagePart: string): void {
    const lines = this.fakedLines('assertLogged')
    if (lines.some((line) => line.level === level && line.message.includes(messagePart))) return
    throw logAssertionError(
      `Expected a ${level} line containing ${JSON.stringify(messagePart)}, but none was logged.`,
      lines,
    )
  }

  /** Fails when a line of `level` whose message contains `messagePart` was logged. */
  assertNotLogged(level: LogLevel, messagePart: string): void {
    const lines = this.fakedLines('assertNotLogged')
    const found = lines.filter((line) => line.level === level && line.message.includes(messagePart))
    if (found.length === 0) return
    throw logAssertionError(
      `Expected no ${level} line containing ${JSON.stringify(messagePart)}, but one was logged.`,
      found,
    )
  }

  /** Fails when anything was logged since `Log.fake()`. */
  assertNothingLogged(): void {
    const lines = this.fakedLines('assertNothingLogged')
    if (lines.length === 0) return
    throw logAssertionError('Expected nothing to be logged.', lines)
  }

  /** Calls `listener` with every line from now on, whatever `LOG_LEVEL` says. @internal */
  listen(listener: (line: LoggedLine) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private fakedLines(method: string): readonly LoggedLine[] {
    if (this.faked === undefined) throw new Error(`Call Log.fake() before Log.${method}().`)
    return this.faked
  }

  /** Writes a line. `target` names who wrote it (Nest's logger context). @internal */
  write(level: LogLevel, message: string, context?: LogContext, target?: string): void {
    if (this.faked !== undefined || this.listeners.size > 0) {
      const request = currentRequest()
      const all = { ...this.sharedContext, ...request?.logContext, ...context }
      const line: LoggedLine = {
        level,
        message: interpolate(message, all),
        context: all,
        requestId: request?.id,
      }
      for (const listener of this.listeners) listener(line)
      if (this.faked !== undefined) {
        this.faked.push(line)
        return
      }
    }
    if (!this.isEnabled(level)) return
    const request = currentRequest()
    const record: LogRecord = {
      time: new Date(),
      level,
      message,
      target,
      context: { ...this.sharedContext, ...request?.logContext, ...context },
      request:
        request === undefined
          ? undefined
          : { id: request.id, method: request.method, path: request.path },
    }
    for (const writer of this.writers) {
      try {
        writer.write(
          this.settings.format === 'json' ? jsonLine(record) : textLine(record, writer.colors),
        )
      } catch {
        // Logging must never break the app (a closed pipe, a full disk).
      }
    }
  }

  /** Flushes and closes the daily file. Marg does this when the app stops. @internal */
  async close(): Promise<void> {
    for (const writer of this.writers) await writer.close?.()
  }
}

function logAssertionError(problem: string, lines: readonly LoggedLine[]) {
  const shown = lines.slice(-20).map((line) => `  ${line.level.toUpperCase()}: ${line.message}`)
  const error = new Error(
    [
      problem,
      lines.length === 0 ? 'Nothing was logged.' : 'Logged lines:',
      ...(lines.length > 20 ? [`  … ${lines.length - 20} more before these`] : []),
      ...shown,
    ].join('\n'),
  )
  error.name = 'AssertionError'
  return error
}

/** `{"time":…,"level":"info","message":…,"context":{…},"request":{"id":…,"method":…,"path":…}}` */
function jsonLine(record: LogRecord) {
  const context = plain(record.context)
  return `${lineSeparatorsEscaped(
    JSON.stringify({
      time: record.time.toISOString(),
      level: record.level,
      message: interpolate(record.message, record.context),
      ...(record.target === undefined ? {} : { target: record.target }),
      context,
      ...(record.request === undefined ? {} : { request: record.request }),
    }),
  )}\n`
}

/** JSON keeps U+2028 and U+2029 as they are; some log viewers break lines there. */
function lineSeparatorsEscaped(json: string) {
  return json.replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

/**
 * Laravel's line: `[2026-12-10 10:15:02.123] INFO: Order placed {"orderId":42} {"request":…}`,
 * with the stack of an error on the lines below.
 */
function textLine(record: LogRecord, colors: NodeJS.WriteStream | undefined) {
  const paint = (format: Parameters<typeof styleText>[0], text: string) =>
    colors === undefined ? text : styleText(format, text, { stream: colors })
  const parts = [
    paint('gray', `[${localTime(record.time)}]`),
    paint(levelColor(record.level), `${record.level.toUpperCase()}:`),
  ]
  if (record.target !== undefined) parts.push(paint('yellow', `[${oneLine(record.target)}]`))
  // A message is one line: a newline or a terminal code from user input can't fake a log line.
  parts.push(oneLine(interpolate(record.message, record.context)))
  const context = plain(record.context) as Record<string, unknown>
  const stacks = Object.values(record.context)
    .filter((value): value is Error => value instanceof Error && value.stack !== undefined)
    .map(stackText)
  if (Object.keys(context).length > 0)
    parts.push(lineSeparatorsEscaped(JSON.stringify(withoutStacks(context))))
  if (record.request !== undefined) {
    parts.push(
      paint(
        'gray',
        JSON.stringify({
          request: record.request.id,
          method: record.request.method,
          path: record.request.path,
        }),
      ),
    )
  }
  const stackLines = stacks.map((stack) => `\n${paint('gray', stack)}`).join('')
  return `${parts.join(' ')}${stackLines}\n`
}

/**
 * Text for one log line: newlines, carriage returns, terminal escape codes and other control
 * characters written as `\n`, `\r`, `\x1b`, … (JSON lines escape them already).
 */
function oneLine(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these are what it escapes.
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (character) => {
    if (character === '\n') return '\\n'
    if (character === '\r') return '\\r'
    if (character === '\t') return '\\t'
    const code = character.charCodeAt(0)
    return code > 0xff
      ? `\\u${code.toString(16).padStart(4, '0')}`
      : `\\x${code.toString(16).padStart(2, '0')}`
  })
}

/**
 * An error's stack for the lines below a text line. Its message is one line (it may hold user
 * input); the `at …` lines below it are the stack's own.
 */
function stackText(error: Error): string {
  const stack = error.stack as string
  const head = `${error.name}: ${error.message}`
  const body = stack.startsWith(head) ? stack.slice(head.length) : stack
  const lines = body.split('\n').map((line) => oneLine(line))
  return stack.startsWith(head) ? `${oneLine(head)}${lines.join('\n')}` : lines.join('\n')
}

function levelColor(level: LogLevel): Parameters<typeof styleText>[0] {
  if (level === 'debug') return 'gray'
  if (level === 'info') return 'green'
  if (level === 'notice') return 'cyan'
  if (level === 'warning') return 'yellow'
  return 'red'
}

/** `2026-12-10 10:15:02.123`, in local time. */
function localTime(date: Date) {
  const two = (value: number) => String(value).padStart(2, '0')
  return (
    `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ` +
    `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}.` +
    String(date.getMilliseconds()).padStart(3, '0')
  )
}

/** `'User {id} failed to log in.'` with `{ id: 7 }` gives `'User 7 failed to log in.'` (PSR-3). */
function interpolate(message: string, context: Record<string, unknown>) {
  if (!message.includes('{')) return message
  return message.replace(/\{([\w.]+)\}/g, (whole, key: string) => {
    if (!(key in context) || isSecret(key)) return whole
    const value = context[key]
    return typeof value === 'string' ? value : (JSON.stringify(plain(value)) ?? String(value))
  })
}

function isSecret(key: string) {
  const normalized = key.toLowerCase().replace(/[_\-\s.]/g, '')
  return secretKeyParts.some((part) => normalized.includes(part))
}

/**
 * The context as plain JSON values: an `Error` becomes `{ class, message, stack }`, secrets
 * (`password`, `token`, …) become `'[hidden]'`, and what JSON can't hold becomes text.
 */
function plain(value: unknown, depth = 0): unknown {
  if (value instanceof Error) {
    return {
      class: value.constructor.name,
      message: value.message,
      ...(value.stack === undefined ? {} : { stack: value.stack }),
    }
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
  if (typeof value === 'bigint') return value.toString()
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    return value === undefined ? null : String(value)
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  if (depth > 8) return '[too deep]'
  if (Array.isArray(value)) return value.map((item) => plain(item, depth + 1))
  const json = (value as { toJSON?: unknown }).toJSON
  if (typeof json === 'function') return plain(json.call(value), depth + 1)
  // Maps and Headers by their keys, like objects (a headers Map holds `authorization` too).
  if (value instanceof Map || (typeof Headers !== 'undefined' && value instanceof Headers)) {
    const result: Record<string, unknown> = {}
    for (const [key, item] of (value as Map<unknown, unknown>).entries()) {
      const name = typeof key === 'string' ? key : inspect(key, { breakLength: Infinity })
      result[name] = isSecret(name) ? '[hidden]' : plain(item, depth + 1)
    }
    return result
  }
  if (value instanceof Set) return [...value].map((item) => plain(item, depth + 1))
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    result[key] = isSecret(key) ? '[hidden]' : plain(item, depth + 1)
  }
  return result
}

/** The context without error stacks (the text format prints them below the line). */
function withoutStacks(context: Record<string, unknown>) {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(context)) {
    if (typeof value === 'object' && value !== null && 'stack' in value && 'class' in value) {
      const { stack: _stack, ...rest } = value as Record<string, unknown>
      result[key] = rest
    } else {
      result[key] = value
    }
  }
  return result
}
