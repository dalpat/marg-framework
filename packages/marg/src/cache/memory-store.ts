import { type CacheStore, now, wholeNumber } from './store.js'

interface Item {
  readonly value: string
  /** Unix seconds; `Infinity` for forever. */
  readonly expiresAt: number
}

/**
 * Keeps the cache in this process's memory (`CACHE_STORE=memory`): for tests and single
 * processes. Each app start has its own, empty memory store. Expired items go when they are read,
 * and in a sweep every `sweepEvery` writes (100).
 */
export class MemoryStore implements CacheStore {
  readonly name = 'memory'
  private readonly items = new Map<string, Item>()
  private readonly locks = new Map<string, { owner: string; expiresAt: number }>()
  /** Writes so far: one in `sweepEvery` drops every expired item (like the database store). */
  private writes = 0

  constructor(private readonly sweepEvery = 100) {}

  /** Counts a write; now and then drops expired items, so keys that are never read again go. */
  private wrote() {
    this.writes += 1
    if (this.sweepEvery > 0 && this.writes % this.sweepEvery === 0) this.dropExpired()
  }

  private dropExpired() {
    let dropped = 0
    const time = now()
    for (const [key, item] of this.items) {
      if (item.expiresAt <= time) dropped += Number(this.items.delete(key))
    }
    for (const [name, lock] of this.locks) {
      if (lock.expiresAt <= time) dropped += Number(this.locks.delete(name))
    }
    return dropped
  }

  private item(key: string) {
    const item = this.items.get(key)
    if (item === undefined) return undefined
    if (item.expiresAt <= now()) {
      this.items.delete(key)
      return undefined
    }
    return item
  }

  async get(key: string) {
    return this.item(key)?.value
  }

  async many(keys: readonly string[]) {
    return keys.map((key) => this.item(key)?.value)
  }

  async put(key: string, value: string, seconds: number | undefined) {
    this.items.set(key, { value, expiresAt: expiry(seconds) })
    this.wrote()
  }

  async putMany(entries: readonly (readonly [string, string])[], seconds: number | undefined) {
    for (const [key, value] of entries) this.items.set(key, { value, expiresAt: expiry(seconds) })
    this.wrote()
  }

  async add(key: string, value: string, seconds: number | undefined) {
    if (this.item(key) !== undefined) return false
    this.items.set(key, { value, expiresAt: expiry(seconds) })
    this.wrote()
    return true
  }

  async increment(key: string, by: number) {
    const item = this.item(key)
    const value = (item === undefined ? 0 : wholeNumber(key, item.value)) + by
    this.items.set(key, { value: String(value), expiresAt: item?.expiresAt ?? Infinity })
    this.wrote()
    return value
  }

  async forget(key: string) {
    return this.item(key) !== undefined && this.items.delete(key)
  }

  async flush() {
    this.items.clear()
    this.locks.clear()
  }

  async prune() {
    return this.dropExpired()
  }

  async acquireLock(name: string, owner: string, seconds: number) {
    const lock = this.locks.get(name)
    // Taken (by anyone, this owner too: a shared `Lock` object must not run twice at once).
    if (lock !== undefined && lock.expiresAt > now()) return false
    this.locks.set(name, { owner, expiresAt: expiry(seconds) })
    return true
  }

  async releaseLock(name: string, owner: string) {
    const lock = this.locks.get(name)
    if (lock === undefined || lock.owner !== owner || lock.expiresAt <= now()) return false
    return this.locks.delete(name)
  }

  async forceReleaseLock(name: string) {
    this.locks.delete(name)
  }

  async lockOwner(name: string) {
    const lock = this.locks.get(name)
    return lock !== undefined && lock.expiresAt > now() ? lock.owner : undefined
  }

  async close() {}
}

function expiry(seconds: number | undefined) {
  return seconds === undefined ? Infinity : now() + seconds
}
