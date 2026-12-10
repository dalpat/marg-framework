import { currentFacadeRoot } from './facade.js'

/**
 * The app's clock. Marg reads the time from it (model timestamps, cache and session expiry, API
 * token expiry, the rate limiter), so a test can move it: `app.travel('25 hours')`. Outside tests
 * it is the real time. Each app has its own clock, so tests never share one.
 */
export class Clock {
  /** The time stands still here (milliseconds), after `travel`, `travelTo` or `freeze`. */
  private frozenAt: number | undefined

  /** The time now, in milliseconds since 1970 (like `Date.now()`). */
  time(): number {
    return this.frozenAt ?? Date.now()
  }

  /** Moves the clock and stops it there (like Laravel's `travel()`). */
  travel(milliseconds: number) {
    this.frozenAt = this.time() + milliseconds
  }

  /** Sets the clock to `date` and stops it there (like Laravel's `travelTo()`). */
  travelTo(date: Date) {
    const time = date.getTime()
    if (Number.isNaN(time)) throw new TypeError('travelTo() needs a valid Date.')
    this.frozenAt = time
  }

  /** Stops the clock at the time now (like Laravel's `freezeTime()`). */
  freeze() {
    this.frozenAt = this.time()
  }

  /** Back to the real time, running (like Laravel's `travelBack()`). */
  travelBack() {
    this.frozenAt = undefined
  }
}

/** The token under which the running app's clock is bound (see `startApp`). @internal */
export const clockToken = Symbol.for('marg.clock')

/** The time now, in milliseconds: the running app's clock, else the real time. @internal */
export function currentTime(): number {
  const clock = currentFacadeRoot()?.boundValue(clockToken) as Clock | undefined
  return clock === undefined ? Date.now() : clock.time()
}

/**
 * The time now, as a `Date`, like Laravel's `now()`. Use it instead of `new Date()` in app code,
 * so tests can move the time (`app.travel('1 day')`).
 *
 * ```ts
 * import { now } from 'marg/core'
 *
 * await post.update({ publishedAt: now() })
 * ```
 */
export function now(): Date {
  return new Date(currentTime())
}
