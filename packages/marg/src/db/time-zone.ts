/**
 * Dates in the database, the Laravel way: stored as the wall time of the app's time zone
 * (`APP_TIMEZONE`, default `UTC`) as `YYYY-MM-DD HH:MM:SS`, the same text on every database, so
 * the server's own time zone never shifts them. @internal
 */

const formats = new Map<string, Intl.DateTimeFormat>()

/** Formats a moment's parts in a time zone (cached: making a formatter is slow). */
function formatter(timeZone: string): Intl.DateTimeFormat {
  let format = formats.get(timeZone)
  if (format === undefined) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formats.set(timeZone, format)
  }
  return format
}

/** A problem with a time zone name, for the config error; `undefined` when it is a real zone. */
export function timeZoneProblem(timeZone: unknown): string | undefined {
  if (typeof timeZone !== 'string' || timeZone === '') {
    return `app.timezone (APP_TIMEZONE) must be a time zone, like UTC or Europe/Berlin, got ${JSON.stringify(timeZone)}`
  }
  try {
    formatter(timeZone)
    return undefined
  } catch {
    return `app.timezone (APP_TIMEZONE) is '${timeZone}', which is not a time zone. Use a name like UTC, Europe/Berlin or Asia/Kolkata`
  }
}

function isUtc(timeZone: string) {
  return timeZone === 'UTC' || timeZone === 'Etc/UTC'
}

/** The wall-clock parts of a moment in a time zone, as a UTC time value (whole seconds). */
function wallClock(time: number, timeZone: string): number {
  const parts: Record<string, number> = {}
  for (const part of formatter(timeZone).formatToParts(new Date(time))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value)
  }
  return Date.UTC(
    parts.year as number,
    (parts.month as number) - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  )
}

/** The moment as the time zone's wall time: `2026-12-10 09:30:00` (milliseconds when asked). */
export function wallTime(date: Date, timeZone: string, milliseconds = false): string {
  const time = date.getTime()
  const shifted = isUtc(timeZone)
    ? time
    : wallClock(time, timeZone) + (time - Math.floor(time / 1000) * 1000)
  const text = new Date(shifted).toISOString()
  const seconds = `${text.slice(0, 10)} ${text.slice(11, 19)}`
  const fraction = text.slice(19, 23)
  return milliseconds && fraction !== '.000' ? `${seconds}${fraction}` : seconds
}

/** The day of the moment in the time zone: `2026-12-10`. */
export function wallDate(date: Date, timeZone: string): string {
  return wallTime(date, timeZone).slice(0, 10)
}

const wallPattern =
  /^(-?\d{4,6})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i

/**
 * Reads a date the database gave as text: `2026-12-10`, `2026-12-10 09:30:00`, with a fraction or
 * an offset. Without an offset it is the time zone's wall time. `undefined` when it is not a date
 * (like MySQL's `0000-00-00` or PostgreSQL's `infinity`).
 */
export function parseWallTime(text: string, timeZone: string): Date | undefined {
  const match = wallPattern.exec(text.trim())
  if (match === null) return undefined
  const [, year, month, day, hour, minute, second, fraction, offset] = match
  const milliseconds = fraction === undefined ? 0 : Number(fraction.slice(0, 3).padEnd(3, '0'))
  const wall = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour ?? 0),
    Number(minute ?? 0),
    Number(second ?? 0),
    milliseconds,
  )
  if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1) return undefined
  if (Number.isNaN(wall)) return undefined
  if (offset !== undefined) {
    if (offset.toUpperCase() === 'Z') return new Date(wall)
    const sign = offset.startsWith('-') ? -1 : 1
    const digits = offset.slice(1).replace(':', '')
    const minutes = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4) || 0)
    return new Date(wall - sign * minutes * 60_000)
  }
  if (isUtc(timeZone)) return new Date(wall)
  // The zone's offset at that moment: guess with the offset at the wall time, then check again
  // (the two differ only next to a daylight saving change).
  const whole = wall - milliseconds
  const offsetAt = (time: number) => wallClock(time, timeZone) - time
  const first = whole - offsetAt(whole)
  const checked = whole - offsetAt(first)
  return new Date(checked + milliseconds)
}
