/** marg/log: The `Log` facade. Settings come from `.env`: LOG_LEVEL, LOG_FORMAT, LOG_CHANNEL. */
// First, before anything that imports Nest: a linked Marg uses the app's packages.
import '../core/app-packages.js'
import { createFacade } from '../core/facade.js'
import { LogManager } from './logger.js'
import { type LogLevel, logLevels } from './settings.js'

export type { LogContext, LoggedLine } from './logger.js'
export { LogManager } from './logger.js'
export type { LogChannel, LogLevel, LogSettings } from './settings.js'
export { logLevels } from './settings.js'

/** The logger used when no app runs (a command, a script): `.env` settings, else the defaults. */
let fallback: LogManager | undefined

/**
 * The log, like Laravel's `Log` facade. Every line of a request carries its id, method and path.
 *
 * ```ts
 * import { Log } from 'marg/log'
 *
 * Log.info('Order placed', { orderId: 42 })
 * Log.error('Payment failed', { error })   // an Error keeps its stack
 * Log.withContext({ tenant: 'acme' })       // on every later line of this request
 * ```
 */
export const Log: LogManager = createFacade<LogManager>('Log', LogManager, () => {
  const level = process.env.LOG_LEVEL ?? ''
  fallback ??= new LogManager(
    {
      level: logLevels.includes(level as LogLevel)
        ? level
        : process.env.APP_ENV === 'local'
          ? 'debug'
          : 'info',
      format: process.env.LOG_FORMAT === 'json' ? 'json' : 'text',
      channels: ['stderr'],
      dailyDays: 14,
    },
    process.cwd(),
  )
  return fallback
})
