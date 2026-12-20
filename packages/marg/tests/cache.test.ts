/**
 * The cache: every method on every store (memory always; the database on SQLite, plus PostgreSQL
 * and MySQL when their URLs are set; Redis when MARG_TEST_REDIS_URL is set, see README), lifetimes,
 * atomic `add` and `increment`, locks across two connections, `Cache.store()` and the rate limiter.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { sql } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, expectTypeOf, test, vi } from 'vitest'
import createCacheTables from '../../../starter/database/migrations/0001_01_01_000001_create_cache_table.js'
import {
  type Cached,
  CacheManager,
  DatabaseStore,
  type Lifetime,
  LockTimeoutError,
  MemoryStore,
  RateLimiterManager,
  Repository,
} from '../src/cache/index.js'
import { RedisStore } from '../src/cache/redis-store.js'
import type { CacheStore } from '../src/cache/store.js'
import { createDatabase, openDatabase } from '../src/db/connect.js'
import { DatabaseManager } from '../src/db/manager.js'
import type { AnyKysely } from '../src/db/schema.js'
import { migrator, settingsFor, testDatabases } from './db-helpers.js'

const repoFolder = join(import.meta.dirname, '..')
const redisUrl = process.env.MARG_TEST_REDIS_URL

/** One store to test: two connections to it (for locks), and a way to clean up. */
interface StoreUnderTest {
  readonly name: string
  /** Fake time works (the store reads the clock in JS, not on a server). */
  readonly fakeTime: boolean
  open(): Promise<{
    first: CacheStore
    second: CacheStore
    /** Database stores: runs `work` in a transaction of the first connection. */
    transaction?: <Result>(work: () => Promise<Result>) => Promise<Result>
    close(): Promise<void>
  }>
}

function storesUnderTest(): StoreUnderTest[] {
  const stores: StoreUnderTest[] = [
    {
      name: 'memory',
      fakeTime: true,
      async open() {
        const store = new MemoryStore()
        return { first: store, second: store, close: async () => {} }
      },
    },
  ]
  for (const database of testDatabases()) {
    stores.push({
      name: `database (${database.driver})`,
      fakeTime: true,
      open: () => openDatabaseStores(database.driver, database.url),
    })
  }
  if (redisUrl) {
    stores.push({
      name: 'redis',
      fakeTime: false,
      async open() {
        const prefix = `marg_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}_`
        const first = await RedisStore.connect({ url: redisUrl }, prefix, repoFolder)
        const second = await RedisStore.connect({ url: redisUrl }, prefix, repoFolder)
        return {
          first,
          second,
          async close() {
            await first.flush()
            await first.close()
            await second.close()
          },
        }
      },
    })
  }
  return stores
}

/** A database of its own with the starter's cache tables, opened twice (two connections). */
async function openDatabaseStores(driver: string, url: string) {
  let admin: AnyKysely | undefined
  let name: string | undefined
  let folder: string | undefined
  if (driver === 'sqlite') {
    // Two connections need a file: each in-memory SQLite database is its own.
    folder = mkdtempSync(join(tmpdir(), 'marg-cache-'))
    url = `sqlite:${join(folder, 'cache.sqlite')}`
  } else {
    name = `marg_cache_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
    admin = await openDatabase(settingsFor(url), import.meta.dirname)
    const serverUrl = new URL(url)
    serverUrl.pathname = `/${name}`
    url = serverUrl.toString()
  }
  const settings = settingsFor(url)
  await createDatabase(settings, import.meta.dirname)
  const one = await openDatabase(settings, import.meta.dirname)
  const two = await openDatabase(settings, import.meta.dirname)
  await migrator(one, settings, { create_cache_tables: createCacheTables }).migrate()
  const firstManager = DatabaseManager.using(settings, one)
  return {
    first: new DatabaseStore(firstManager, { pruneEvery: 0 }),
    second: new DatabaseStore(DatabaseManager.using(settings, two), { pruneEvery: 0 }),
    transaction: <Result>(work: () => Promise<Result>) => firstManager.transaction(work),
    async close() {
      await one.destroy()
      await two.destroy()
      if (admin !== undefined && name !== undefined) {
        await sql`drop database if exists ${sql.id(name)}`.execute(admin)
        await admin.destroy()
      }
      if (folder !== undefined) rmSync(folder, { recursive: true, force: true })
    },
  }
}

for (const storeUnderTest of storesUnderTest()) {
  describe(`cache store: ${storeUnderTest.name}`, () => {
    let opened: Awaited<ReturnType<StoreUnderTest['open']>>
    let cache: Repository
    let other: Repository // the same store through a second connection

    beforeAll(async () => {
      opened = await storeUnderTest.open()
      cache = new Repository(opened.first)
      other = new Repository(opened.second)
    })

    afterEach(async () => {
      vi.useRealTimers()
      await cache.flush()
    })

    afterAll(async () => {
      await opened?.close()
    })

    /** Moves the clock on: fake time when the store allows it, else really waits. */
    async function later(seconds: number) {
      if (storeUnderTest.fakeTime) vi.setSystemTime(Date.now() + seconds * 1000)
      else await sleep(seconds * 1000)
    }
    function useFakeTime() {
      if (storeUnderTest.fakeTime) vi.useFakeTimers({ toFake: ['Date'] })
    }
    /** A lifetime that is short on Redis (real time) and long enough elsewhere. */
    const short: Lifetime = storeUnderTest.fakeTime ? '10 seconds' : '0.3 seconds'
    const shortSeconds = storeUnderTest.fakeTime ? 11 : 0.5

    test('get, put, has, missing, forget, pull; values come back as JSON (Dates stay Dates)', async () => {
      expect(await cache.get('nothing')).toBeNull()
      expect(await cache.get('nothing', 'fallback')).toBe('fallback')
      expect(await cache.has('nothing')).toBe(false)
      expect(await cache.missing('nothing')).toBe(true)

      const at = new Date('2026-12-10T10:00:00.000Z')
      await cache.put('order', { id: 7, at, tags: ['a', 'b'], note: null }, '1 hour')
      const order = await cache.get<{ id: number; at: Date; tags: string[]; note: null }>('order')
      expect(order).toEqual({ id: 7, at, tags: ['a', 'b'], note: null })
      expect(order?.at).toBeInstanceOf(Date)
      expect(await other.get('order')).toEqual(order) // the other connection sees it
      expect(await cache.has('order')).toBe(true)

      await cache.put('count', 3)
      expect(await cache.get('count')).toBe(3)
      expect(await cache.pull('count')).toBe(3)
      expect(await cache.has('count')).toBe(false)
      expect(await cache.pull('count', 0)).toBe(0)

      expect(await cache.forget('order')).toBe(true)
      expect(await cache.forget('order')).toBe(false)
      expect(await cache.get('order')).toBeNull()

      // A key longer than the database column still works (it is hashed there).
      const long = `k${'x'.repeat(400)}`
      await cache.put(long, 'long key', 60)
      expect(await cache.get(long)).toBe('long key')
    })

    test('many, putMany, forever, flush', async () => {
      await cache.putMany({ a: 1, b: 'two', c: { three: 3 } }, '10 minutes')
      expect(await cache.many(['a', 'b', 'c', 'd'])).toEqual({
        a: 1,
        b: 'two',
        c: { three: 3 },
        d: null,
      })
      await cache.forever('kept', true)
      expect(await cache.get('kept')).toBe(true)
      await cache.flush()
      expect(await cache.many(['a', 'kept'])).toEqual({ a: null, kept: null })
    })

    test('lifetimes: strings, seconds and Dates expire; 0 or less removes', async () => {
      useFakeTime()
      await cache.put('short', 'x', short)
      await cache.put('date', 'x', new Date(Date.now() + 60 * 60 * 1000))
      await cache.forever('forever', 'x')
      expect(await cache.get('short')).toBe('x')
      await later(shortSeconds)
      expect(await cache.get('short')).toBeNull()
      expect(await cache.get('date')).toBe('x')
      expect(await cache.get('forever')).toBe('x')

      await cache.put('gone', 'x', 0)
      expect(await cache.has('gone')).toBe(false)
      await cache.put('date', 'x', -5)
      expect(await cache.has('date')).toBe(false)
      expect(await cache.add('never', 'x', 0)).toBe(false)
      await cache.putMany({ forever: 'y' }, '-1 seconds')
      expect(await cache.has('forever')).toBe(false)
    })

    test('remember runs the callback once, then gives the cached value; rememberForever too', async () => {
      useFakeTime()
      const make = vi.fn(async () => ({ posts: [{ id: 1, title: 'Hello' }], at: new Date(0) }))
      const first = await cache.remember('posts', short, make)
      const second = await cache.remember('posts', short, make)
      expect(make).toHaveBeenCalledTimes(1)
      expect(second).toEqual(first)
      expect(second.at).toBeInstanceOf(Date)
      expectTypeOf(second).toEqualTypeOf<{ posts: { id: number; title: string }[]; at: Date }>()

      await later(shortSeconds)
      await cache.remember('posts', short, make)
      expect(make).toHaveBeenCalledTimes(2)

      const forever = vi.fn(() => 42)
      expect(await cache.rememberForever('answer', forever)).toBe(42)
      expect(await cache.rememberForever('answer', forever)).toBe(42)
      expect(forever).toHaveBeenCalledTimes(1)

      // A hit and a miss look the same: methods are gone both times.
      class Point {
        constructor(
          readonly x: number,
          readonly y: number,
        ) {}
        length() {
          return Math.hypot(this.x, this.y)
        }
      }
      const point = await cache.remember('point', 60, () => new Point(3, 4))
      expect(point).toEqual({ x: 3, y: 4 })
      expect(point).not.toBeInstanceOf(Point)
      expectTypeOf(point).toEqualTypeOf<{ readonly x: number; readonly y: number }>()
    })

    test('add is atomic: of 20 at the same time, exactly one wins; an expired key can be added', async () => {
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
          (index % 2 === 0 ? cache : other).add('job', index, '1 minute'),
        ),
      )
      expect(results.filter(Boolean)).toHaveLength(1)
      const winner = results.indexOf(true)
      expect(await cache.get('job')).toBe(winner)

      useFakeTime()
      await cache.put('old', 'x', short)
      expect(await cache.add('old', 'y', '1 minute')).toBe(false)
      await later(shortSeconds)
      expect(await cache.add('old', 'y', '1 minute')).toBe(true)
      expect(await cache.get('old')).toBe('y')
    })

    test('increment and decrement are atomic; a missing key starts at 0; the lifetime stays', async () => {
      expect(await cache.increment('views')).toBe(1)
      expect(await cache.increment('views', 5)).toBe(6)
      expect(await cache.decrement('views', 2)).toBe(4)
      expect(await cache.decrement('missing')).toBe(-1)

      await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
          (index % 2 === 0 ? cache : other).increment('hits'),
        ),
      )
      expect(await cache.get('hits')).toBe(20)

      useFakeTime()
      await cache.put('window', 1, short)
      expect(await cache.increment('window')).toBe(2)
      await later(shortSeconds)
      expect(await cache.get('window')).toBeNull()

      await cache.put('text', 'abc')
      await expect(cache.increment('text')).rejects.toThrow(
        "Cache: 'text' is not a whole number, so it cannot be incremented.",
      )
      await expect(cache.increment('views', 1.5)).rejects.toThrow('increment needs a whole number')
    })

    test('locks: one holder across two connections; run, block, release, restoreLock, expiry', async () => {
      const mine = cache.lock('reports', '10 seconds')
      const theirs = other.lock('reports', '10 seconds')
      expect(await mine.acquire()).toBe(true)
      expect(await mine.isOwned()).toBe(true)
      expect(await theirs.acquire()).toBe(false)
      expect(await theirs.run(() => 'ran')).toBe(false)
      expect(await theirs.release()).toBe(false) // not theirs to free
      expect(await mine.release()).toBe(true)

      // run frees the lock, also when the work throws.
      expect(await theirs.run(async () => 'ran')).toBe('ran')
      await expect(
        mine.run(() => {
          throw new Error('boom')
        }),
      ).rejects.toThrow('boom')
      expect(await theirs.acquire()).toBe(true)

      // restoreLock: the same owner elsewhere (another request, a job) frees it.
      expect(await other.restoreLock('reports', theirs.owner).release()).toBe(true)

      // block waits for the lock: a holder that frees it in time lets the work run.
      expect(await mine.acquire()).toBe(true)
      setTimeout(() => void mine.release(), 150)
      expect(await theirs.block('3 seconds', () => 'after waiting')).toBe('after waiting')
      expect(await mine.acquire()).toBe(true)
      await expect(theirs.block(0.3, () => 'never')).rejects.toBeInstanceOf(LockTimeoutError)
      await theirs.forceRelease()
      expect(await theirs.block(1)).toBe(true)
      await theirs.release()

      // A lock frees itself after its lifetime, so a crashed holder never keeps it.
      useFakeTime()
      const crashed = cache.lock('nightly', short)
      expect(await crashed.acquire()).toBe(true)
      expect(await other.lock('nightly', '10 seconds').acquire()).toBe(false)
      await later(shortSeconds)
      expect(await other.lock('nightly', '10 seconds').acquire()).toBe(true)
      expect(() => cache.lock('x', 0)).toThrow('A lock needs a lifetime of more than 0 seconds')
    })

    test('a lock is held once, even by the same Lock object; restoreLock never shortens it (#9)', async () => {
      useFakeTime()
      const lock = cache.lock('shared', '10 seconds')
      expect(await lock.acquire()).toBe(true)
      expect(await lock.acquire()).toBe(false)
      expect(await lock.run(() => 'twice')).toBe(false)
      // The owner elsewhere may free it, but not take it again (that would shorten it to 1 s).
      expect(await cache.restoreLock('shared', lock.owner).acquire()).toBe(false)
      await later(storeUnderTest.fakeTime ? 2 : 1.2)
      expect(await lock.isOwned()).toBe(true)
      expect(await other.lock('shared', '10 seconds').acquire()).toBe(false)
      expect(await lock.release()).toBe(true)

      // A Lock shared by two requests (one object, one owner): one runs, the other is refused.
      const shared = cache.lock('report', '10 seconds')
      let running = 0
      let most = 0
      const work = async () => {
        running += 1
        most = Math.max(most, running)
        await sleep(50)
        running -= 1
        return 'ran'
      }
      const results = await Promise.all([shared.run(work), shared.run(work), shared.run(work)])
      expect(results.filter((result) => result === 'ran')).toHaveLength(1)
      expect(most).toBe(1)
    })

    test('increment inside a transaction counts what other connections did (#14)', async () => {
      // SQLite allows one writer at a time across connections, so this runs on servers only.
      if (opened.transaction === undefined || storeUnderTest.name.includes('sqlite')) return
      await cache.put('hits', 1, '1 hour')
      const result = await opened.transaction(async () => {
        expect(await cache.get('hits')).toBe(1) // the transaction now reads from its snapshot
        expect(await other.increment('hits')).toBe(2) // another connection, outside it
        return cache.increment('hits')
      })
      expect(result).toBe(3)
      expect(await other.get('hits')).toBe(3)
    })

    test('RateLimiter.attempt counts and checks in one step: of 20 at once, 5 run (#7)', async () => {
      const limiter = new RateLimiterManager(cache)
      const key = 'login:race@example.com|127.0.0.1'
      let ran = 0
      const results = await Promise.all(
        Array.from({ length: 20 }, () =>
          limiter.attempt(key, 5, async () => {
            ran += 1
            await sleep(20)
            return 'checked'
          }),
        ),
      )
      expect(ran).toBe(5)
      expect(results.filter((result) => result === 'checked')).toHaveLength(5)
      expect(results.filter((result) => result === false)).toHaveLength(15)
      expect(await limiter.tooManyAttempts(key, 5)).toBe(true)
      // A callback with no result gives true, like Laravel's.
      await limiter.clear(key)
      expect(await limiter.attempt(key, 5, () => undefined)).toBe(true)
      expect(await limiter.attempts(key)).toBe(1)
    })

    test('prune deletes expired items and locks (database); RateLimiter counts in the store', async () => {
      useFakeTime()
      await cache.put('a', 1, short)
      await cache.put('b', 1, '1 hour')
      await cache.lock('l', short).acquire()
      await later(shortSeconds)
      const pruned = await cache.prune()
      expect(pruned).toBe(storeUnderTest.name === 'redis' ? 0 : 2) // Redis expires keys itself
      expect(await cache.get('b')).toBe(1)
      vi.useRealTimers()

      const limiter = new RateLimiterManager(cache)
      const key = 'login:asha@example.com|127.0.0.1'
      expect(await limiter.hit(key)).toBe(1)
      expect(await new RateLimiterManager(other).hit(key)).toBe(2)
      expect(await limiter.attempts(key)).toBe(2)
      expect(await limiter.tooManyAttempts(key, 2)).toBe(true)
      expect(await limiter.availableIn(key)).toBeGreaterThan(58)
      await limiter.clear(key)
      expect(await limiter.attempts(key)).toBe(0)
    })
  })
}

test('Cache.store(): the default store and named stores; a missing store is a clear error', async () => {
  const manager = new CacheManager({ default: 'memory' }, undefined, repoFolder)
  await manager.put('k', 'default store')
  expect(await manager.store('memory').get('k')).toBe('default store')
  expect(manager.store()).toBe(manager.store('memory'))
  await expect(manager.store('database').get('k')).rejects.toThrow(
    "The cache store 'database' needs the app's database (config/database.ts).",
  )
  // @ts-expect-error not a store name
  expect(() => manager.store('file')).not.toThrow()
  await expect(
    new CacheManager({ default: 'file' }, undefined, repoFolder).get('k'),
  ).rejects.toThrow("There is no cache store 'file'. Use one of: database, memory, redis.")
  await manager.close()
})

test('Redis: a server that is not there stops start-up with a clear message', async () => {
  await expect(
    RedisStore.connect({ host: '127.0.0.1', port: 1 }, 'x_', repoFolder),
  ).rejects.toThrow('Marg cannot connect to Redis at 127.0.0.1:1: ')
})

test('lifetimes are typed: a typo is a TypeScript error', async () => {
  const good: Lifetime[] = [
    '10 minutes',
    '1 hour',
    '30 seconds',
    '2 days',
    '1 week',
    90,
    new Date(),
  ]
  expect(good).toHaveLength(7)
  // @ts-expect-error 'minuts' is not a time unit
  const typo: Lifetime = '10 minuts'
  // @ts-expect-error a number is needed before the unit
  const noNumber: Lifetime = 'ten minutes'
  expect([typo, noNumber]).toHaveLength(2)
  const cache = new Repository(new MemoryStore())
  // @ts-expect-error 'hourz' is not a time unit
  await expect(cache.put('k', 'v', '1 hourz')).rejects.toThrow('A cache lifetime must be like')
  expect(() => cache.lock('k', 'soon' as Lifetime)).toThrow(
    "A cache lifetime must be like '10 minutes', '1 hour' or a number of seconds, got \"soon\".",
  )

  expectTypeOf<Cached<{ at: Date; n: number; f(): void }>>().toEqualTypeOf<{
    at: Date
    n: number
  }>()
  expectTypeOf<Cached<string | undefined>>().toEqualTypeOf<string | null>()
  expectTypeOf(cache.get<{ id: number }>('k')).resolves.toEqualTypeOf<{ id: number } | null>()
  expectTypeOf(cache.get('k', 0)).resolves.toEqualTypeOf<number>()
})

test('the memory store drops expired items as it goes, not only when they are read again', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const store = new MemoryStore()
    // Like a rate limit for 1,000 guests: a count and a timer each, never read again.
    for (let i = 0; i < 1000; i++) {
      await store.add(`limiter:ip-${i}`, '1', 60)
      await store.put(`limiter:ip-${i}:timer`, '1', 60)
    }
    vi.setSystemTime(Date.now() + 61_000)
    // New writes (other keys) sweep the old ones away.
    for (let i = 0; i < 200; i++) await store.put(`fresh-${i}`, '1', 60)

    // Nothing expired is left for prune() to find.
    expect(await store.prune()).toBe(0)
    expect(await store.get('fresh-0')).toBe('1')
  } finally {
    vi.useRealTimers()
  }
})
