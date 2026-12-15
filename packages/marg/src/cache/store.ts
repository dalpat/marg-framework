import { currentTime } from '../core/clock.js'

/**
 * What a cache store does. Values are already JSON text here; lifetimes are seconds (`undefined`:
 * forever). The `Cache` facade (a `Repository`) turns values and lifetimes into these.
 */
export interface CacheStore {
  /** The store's name: `memory`, `database` or `redis`. */
  readonly name: string
  /** The stored text, or `undefined` when the key is missing or expired. */
  get(key: string): Promise<string | undefined>
  many(keys: readonly string[]): Promise<(string | undefined)[]>
  put(key: string, value: string, seconds: number | undefined): Promise<void>
  putMany(
    entries: readonly (readonly [string, string])[],
    seconds: number | undefined,
  ): Promise<void>
  /** Stores only when the key is missing (or expired), in one atomic step. True when stored. */
  add(key: string, value: string, seconds: number | undefined): Promise<boolean>
  /**
   * Adds `by` (may be negative) to a whole number and gives the new number, in one atomic step. A
   * missing key starts at 0 and lives forever; an existing key keeps its lifetime.
   */
  increment(key: string, by: number): Promise<number>
  /** Removes the key. True when it was there. */
  forget(key: string): Promise<boolean>
  /** Removes every key of this store. */
  flush(): Promise<void>
  /** Deletes expired items (and expired locks). Gives how many. */
  prune(): Promise<number>

  /** Takes the lock `name` for `owner` when it is free or expired (never again for the same owner). */
  acquireLock(name: string, owner: string, seconds: number): Promise<boolean>
  /** Frees the lock `name` only when `owner` holds it. True when it did. */
  releaseLock(name: string, owner: string): Promise<boolean>
  /** Frees the lock `name`, whoever holds it. */
  forceReleaseLock(name: string): Promise<void>
  /** Who holds the lock `name` now, or `undefined`. */
  lockOwner(name: string): Promise<string | undefined>

  /** Closes connections (the app stopped). */
  close(): Promise<void>
}

/** Unix time in seconds (with a fraction), from the app's clock (tests can move it). */
export function now() {
  return currentTime() / 1000
}

/** A stored text as a whole number, for `increment`; a clear error when it is not one. */
export function wholeNumber(key: string, text: string): number {
  const value: unknown = JSON.parse(text)
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new TypeError(`Cache: '${key}' is not a whole number, so it cannot be incremented.`)
  }
  return value
}
