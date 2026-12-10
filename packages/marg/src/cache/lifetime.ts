import { currentTime } from '../core/clock.js'

/**
 * How long a cache item (or a lock) lives: `'10 minutes'`, `'1 hour'`, `'30 seconds'`, `'2 days'`,
 * a number of seconds, or a `Date` to live until. A typo (`'10 minuts'`) is a TypeScript error.
 */
export type Lifetime = number | `${number} ${TimeUnit}` | Date

/** The units a lifetime may use. */
export type TimeUnit =
  | 'second'
  | 'seconds'
  | 'minute'
  | 'minutes'
  | 'hour'
  | 'hours'
  | 'day'
  | 'days'
  | 'week'
  | 'weeks'

const unitSeconds: Readonly<Record<TimeUnit, number>> = {
  second: 1,
  seconds: 1,
  minute: 60,
  minutes: 60,
  hour: 3600,
  hours: 3600,
  day: 86_400,
  days: 86_400,
  week: 604_800,
  weeks: 604_800,
}

/**
 * The lifetime in seconds (may have a fraction). 0 or less means "already gone", like Laravel:
 * `put` with it removes the item.
 */
export function lifetimeSeconds(lifetime: Lifetime): number {
  if (lifetime instanceof Date) return (lifetime.getTime() - currentTime()) / 1000
  if (typeof lifetime === 'number') {
    if (Number.isFinite(lifetime)) return lifetime
  } else {
    const match = /^\s*(-?\d+(?:\.\d+)?)\s+([a-z]+)\s*$/.exec(lifetime)
    const unit = match?.[2] as TimeUnit | undefined
    if (match !== null && unit !== undefined && unit in unitSeconds) {
      return Number(match[1]) * unitSeconds[unit]
    }
  }
  throw new TypeError(
    `A cache lifetime must be like '10 minutes', '1 hour' or a number of seconds, got ${JSON.stringify(lifetime)}.`,
  )
}
