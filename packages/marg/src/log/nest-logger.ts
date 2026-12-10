import { inspect } from 'node:util'
import type { LoggerService } from '@nestjs/common'
import type { LogContext, LogManager } from './logger.js'
import type { LogLevel } from './settings.js'

/**
 * Nest's start-up chatter ("Mapped {/api/posts, GET} route"): written at `debug`, like Laravel
 * Rust and Go write their own framework lines, so production logs (`info`) stay short.
 */
const frameworkTargets = new Set([
  'NestFactory',
  'InstanceLoader',
  'RoutesResolver',
  'RouterExplorer',
  'NestApplication',
  'RouterModule',
])

/**
 * Marg's logger as Nest's logger (`NestFactory.create(…, { logger })`), so Nest's lines and
 * `new Logger('X').log(…)` go through `Log`: same format, level and channels. @internal
 */
export class NestLogger implements LoggerService {
  constructor(private readonly logger: LogManager) {}

  log(message: unknown, ...params: unknown[]) {
    this.forward('info', message, params)
  }

  error(message: unknown, ...params: unknown[]) {
    this.forward('error', message, params, true)
  }

  warn(message: unknown, ...params: unknown[]) {
    this.forward('warning', message, params)
  }

  debug(message: unknown, ...params: unknown[]) {
    this.forward('debug', message, params)
  }

  verbose(message: unknown, ...params: unknown[]) {
    this.forward('debug', message, params)
  }

  fatal(message: unknown, ...params: unknown[]) {
    this.forward('critical', message, params)
  }

  /**
   * Nest calls `log(message, context)`, `log(message, …values, context)` and
   * `error(message, stack, context)`: the last text is who wrote it; a stack becomes an error.
   */
  private forward(level: LogLevel, message: unknown, params: unknown[], mayHaveStack = false) {
    const rest = [...params]
    const target =
      rest.length > 0 && typeof rest.at(-1) === 'string' ? (rest.pop() as string) : undefined
    const context: Record<string, unknown> = {}
    const values: unknown[] = []

    if (message instanceof Error) {
      // Nest's exception handler logs the error itself: a 5xx. An HTTP-shaped error below 500 is
      // a client error, which is not logged (like Laravel Rust and Go).
      const status = (message as { statusCode?: unknown }).statusCode
      if (typeof status === 'number' && status < 500) return
      context.exception = message
    }
    for (const value of rest) {
      if (mayHaveStack && typeof value === 'string' && /\n\s+at /.test(value)) {
        const error = new Error(typeof message === 'string' ? message : String(message))
        error.stack = value
        context.exception = error
      } else if (value instanceof Error) {
        context.exception = value
      } else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        Object.assign(context, value)
      } else if (value !== undefined) {
        values.push(value)
      }
    }
    if (values.length > 0) context.values = values
    if (level === 'info' && target !== undefined && frameworkTargets.has(target)) level = 'debug'
    this.logger.write(level, text(message), context as LogContext, target)
  }
}

function text(message: unknown) {
  if (typeof message === 'string') return message
  if (message instanceof Error) return message.message
  return inspect(message, { breakLength: Infinity, depth: 4 })
}
