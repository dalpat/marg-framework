import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { type Lifetime, lifetimeSeconds } from './lifetime.js'
import type { CacheStore } from './store.js'

/** `lock.block(wait, …)` waited `wait` and the lock was still taken. */
export class LockTimeoutError extends Error {
  override readonly name = 'LockTimeoutError'
}

/**
 * An atomic lock, like Laravel's `Cache::lock()`: only one holder at a time, across every process
 * that shares the store (database or Redis). It frees itself after its lifetime, so a crashed
 * process never keeps it forever.
 *
 * ```ts
 * await Cache.lock('reports', '10 seconds').run(async () => {
 *   // only one process runs this at a time
 * })
 * ```
 */
export class Lock {
  /** Who holds the lock: a random id per `Lock`. Pass it to `Cache.restoreLock()` elsewhere. */
  readonly owner: string
  private readonly seconds: number

  /** @internal Use `Cache.lock(name, lifetime)`. */
  constructor(
    private readonly store: () => Promise<CacheStore>,
    /** The lock's name, like `'reports'`. */
    readonly name: string,
    lifetime: Lifetime,
    owner?: string,
  ) {
    this.seconds = lifetimeSeconds(lifetime)
    if (!(this.seconds > 0)) {
      throw new TypeError(
        `A lock needs a lifetime of more than 0 seconds, got ${String(lifetime)}.`,
      )
    }
    this.owner = owner ?? randomBytes(16).toString('hex')
  }

  /** Takes the lock if it is free. True when you have it; then `release()` it when done. */
  async acquire(): Promise<boolean> {
    return (await this.store()).acquireLock(this.name, this.owner, this.seconds)
  }

  /** Frees the lock, if you still hold it. True when it did. */
  async release(): Promise<boolean> {
    return (await this.store()).releaseLock(this.name, this.owner)
  }

  /** Frees the lock, whoever holds it. */
  async forceRelease(): Promise<void> {
    await (await this.store()).forceReleaseLock(this.name)
  }

  /** True when this `Lock` holds the lock now. */
  async isOwned(): Promise<boolean> {
    return (await (await this.store()).lockOwner(this.name)) === this.owner
  }

  /**
   * Runs `work` with the lock, then frees it (also when `work` throws). Gives what `work` gives,
   * or `false` at once when someone else holds the lock (like Laravel's `get`).
   */
  async run<Result>(work: () => Result | Promise<Result>): Promise<Result | false> {
    if (!(await this.acquire())) return false
    try {
      return await work()
    } finally {
      await this.release()
    }
  }

  /**
   * Waits up to `wait` for the lock (`'5 seconds'`), then runs `work` with it and frees it.
   * Without `work`, gives `true` and you `release()` it. Still taken after `wait`: throws a
   * `LockTimeoutError`.
   */
  async block(wait: Lifetime): Promise<true>
  async block<Result>(wait: Lifetime, work: () => Result | Promise<Result>): Promise<Result>
  async block<Result>(
    wait: Lifetime,
    work?: () => Result | Promise<Result>,
  ): Promise<Result | true> {
    const deadline = Date.now() + lifetimeSeconds(wait) * 1000
    while (!(await this.acquire())) {
      const left = deadline - Date.now()
      if (left <= 0) {
        throw new LockTimeoutError(`The lock '${this.name}' was still taken after ${String(wait)}.`)
      }
      await sleep(Math.min(250, left))
    }
    if (work === undefined) return true
    try {
      return await work()
    } finally {
      await this.release()
    }
  }
}
