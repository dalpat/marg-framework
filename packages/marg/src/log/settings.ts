/** The log levels of RFC 5424 (and Laravel), from the most to the least severe. */
export const logLevels = [
  'emergency',
  'alert',
  'critical',
  'error',
  'warning',
  'notice',
  'info',
  'debug',
] as const

export type LogLevel = (typeof logLevels)[number]

/** Where log lines go (`LOG_CHANNEL`, a comma list): the terminal or a file per day. */
export const logChannels = ['stderr', 'stdout', 'daily'] as const

export type LogChannel = (typeof logChannels)[number]

/** `Config.log`: read from `.env` only (no config file needed), like Laravel Rust and Go. */
export interface LogSettings {
  /** `LOG_LEVEL`: the least severe level written. Default `debug` when `APP_ENV=local`, else `info`. */
  readonly level: string
  /** `LOG_FORMAT`: `text` (default) or `json` (one JSON object per line). */
  readonly format: string
  /** `LOG_CHANNEL`: `stderr` (default), `stdout`, `daily`, or a comma list like `stderr,daily`. */
  readonly channels: readonly string[]
  /** `LOG_DAILY_DAYS`: how many daily files to keep (default 14). */
  readonly dailyDays: number
}

/** What is wrong with the log settings, as start-up problems. */
export function logSettingsProblems(settings: Partial<LogSettings> | undefined): string[] {
  const problems: string[] = []
  const { level, format, channels, dailyDays } = settings ?? {}
  if (!logLevels.includes(level as LogLevel)) {
    problems.push(`LOG_LEVEL must be one of ${logLevels.join(', ')}, got ${JSON.stringify(level)}`)
  }
  if (format !== 'text' && format !== 'json') {
    problems.push(`LOG_FORMAT must be text or json, got ${JSON.stringify(format)}`)
  }
  const wrong = (channels ?? []).filter((channel) => !logChannels.includes(channel as LogChannel))
  if (!Array.isArray(channels) || wrong.length > 0) {
    problems.push(
      `LOG_CHANNEL must be ${logChannels.join(', ')} or a comma list of them, got ${JSON.stringify(wrong.join(',') || channels)}`,
    )
  }
  if (!Number.isInteger(dailyDays) || (dailyDays as number) < 1) {
    problems.push(
      `LOG_DAILY_DAYS must be a whole number of 1 or more, got ${JSON.stringify(dailyDays)}`,
    )
  }
  return problems
}
