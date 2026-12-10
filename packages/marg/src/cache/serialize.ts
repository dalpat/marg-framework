/**
 * Cache values are stored as JSON, so every store (memory, database, Redis) gives back the same
 * thing. `Date`s come back as `Date`s. A model comes back as its JSON (its fields, without
 * methods), the same data a controller would send.
 */

/** Marks a `Date` in the stored JSON: `{ "$marg:date": "2026-12-10T10:00:00.000Z" }`. */
const dateTag = '$marg:date'

/** The value as the stored text. */
export function encode(value: unknown): string {
  if (typeof value === 'bigint') throw new TypeError('A bigint cannot be cached: store it as text.')
  const text = JSON.stringify(value, function (this: Record<string, unknown>, key, item) {
    const raw = this[key]
    if (raw instanceof Date) {
      return { [dateTag]: Number.isNaN(raw.getTime()) ? null : raw.toISOString() }
    }
    if (typeof item === 'bigint') {
      throw new TypeError(`A bigint cannot be cached (at '${key}'): store it as text.`)
    }
    return item
  })
  // `undefined` and functions have no JSON: they are stored as null (a miss), like Laravel.
  return text ?? 'null'
}

/** The stored text as the value. */
export function decode(text: string): unknown {
  return JSON.parse(text, (_key, item: unknown) => {
    if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
      const keys = Object.keys(item)
      if (keys.length === 1 && keys[0] === dateTag) {
        const iso = (item as Record<string, unknown>)[dateTag]
        return typeof iso === 'string' ? new Date(iso) : new Date(Number.NaN)
      }
    }
    return item
  })
}

/**
 * What a value is after a trip through the cache: its JSON shape. `Date` stays `Date`; methods
 * are gone; a model is its fields; a class with a typed `toJSON()` (like a paginator) is what that
 * gives.
 */
export type Cached<T> = T extends Date
  ? Date
  : T extends string | number | boolean | null
    ? T
    : T extends undefined | symbol | ((...args: never[]) => unknown)
      ? null
      : T extends readonly (infer Item)[]
        ? Cached<Item>[]
        : T extends { toJSON(): infer Json }
          ? string extends keyof Json
            ? CachedObject<T>
            : Cached<Json>
          : T extends object
            ? CachedObject<T>
            : T

/** An object's fields (not its methods, not symbol keys), each as it is after the cache. */
type CachedObject<T> = {
  [Key in keyof T as Key extends string | number
    ? T[Key] extends (...args: never[]) => unknown
      ? never
      : Key
    : never]: Cached<T[Key]>
}
