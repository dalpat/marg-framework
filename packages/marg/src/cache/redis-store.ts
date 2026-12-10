import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { type CacheStore, wholeNumber } from './store.js'

/** `Config.cache.redis`: the Redis server, from `REDIS_URL` or the `REDIS_*` parts. */
export interface RedisSettings {
  /** `redis://user:password@host:6379/0` (`rediss://` for TLS). When set, it wins. */
  readonly url?: string | undefined
  readonly host?: string | undefined
  readonly port?: number | undefined
  readonly username?: string | undefined
  readonly password?: string | undefined
  /** The database number (`REDIS_DB`, default 0). */
  readonly database?: number | undefined
}

/** The few calls Marg makes on the `redis` package's client. */
interface RedisClient {
  connect(): Promise<unknown>
  sendCommand(args: string[]): Promise<unknown>
  multi(): { addCommand(args: string[]): unknown; exec(): Promise<unknown> }
  close(): Promise<void>
  destroy(): void
  on(event: 'error', listener: (error: Error) => void): unknown
}

type CreateClient = (options: Record<string, unknown>) => RedisClient

/** Takes a lock (or extends it when this owner holds it), in one step. */
const acquireScript = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('pexpire', KEYS[1], ARGV[2])
end
if redis.call('set', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) then return 1 end
return 0`

/** Frees a lock only when this owner holds it, in one step. */
const releaseScript = `
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end
return 0`

/**
 * Keeps the cache in Redis (`CACHE_STORE=redis`), through the official `redis` package (the app
 * installs it). Every key starts with `CACHE_PREFIX`, so apps can share one Redis server, and
 * `Cache.flush()` only removes this app's keys.
 */
export class RedisStore implements CacheStore {
  readonly name = 'redis'

  private constructor(
    private readonly client: RedisClient,
    private readonly prefix: string,
  ) {}

  /** Connects (once), so a wrong `.env` shows up at once with a clear message. */
  static async connect(settings: RedisSettings, prefix: string, appFolder: string) {
    const createClient = await importRedis(appFolder)
    const where = describe(settings)
    let ready = false
    const client = createClient({
      ...(settings.url ? { url: settings.url } : {}),
      socket: {
        ...(settings.url
          ? {}
          : { host: settings.host ?? '127.0.0.1', port: settings.port ?? 6379 }),
        connectTimeout: 10_000,
        // The first connection fails at once (a clear error); later, reconnect with a backoff.
        reconnectStrategy: (retries: number, cause: Error) =>
          ready ? Math.min(retries * 100, 3000) : cause,
      },
      ...(settings.url || settings.username === undefined ? {} : { username: settings.username }),
      ...(settings.url || settings.password === undefined ? {} : { password: settings.password }),
      ...(settings.url || settings.database === undefined ? {} : { database: settings.database }),
    })
    // A connection that breaks later must not crash the app; commands fail until it is back.
    client.on('error', (error) => {
      if (ready) console.error(`The Redis connection to ${where} broke: ${error.message}`)
    })
    try {
      await client.connect()
    } catch (error) {
      client.destroy()
      throw new Error(
        `Marg cannot connect to Redis at ${where}: ${(error as Error).message || String(error)}.\n` +
          'Is Redis running? Check REDIS_URL (or REDIS_HOST, REDIS_PORT, REDIS_PASSWORD) in .env.',
        { cause: error },
      )
    }
    ready = true
    return new RedisStore(client, prefix)
  }

  private key(key: string) {
    return `${this.prefix}${key}`
  }

  private lockKey(name: string) {
    return `${this.prefix}lock:${name}`
  }

  private command(...args: string[]) {
    return this.client.sendCommand(args)
  }

  async get(key: string) {
    const value = await this.command('GET', this.key(key))
    return value === null ? undefined : String(value)
  }

  async many(keys: readonly string[]) {
    if (keys.length === 0) return []
    const values = (await this.command('MGET', ...keys.map((key) => this.key(key)))) as unknown[]
    return values.map((value) => (value === null ? undefined : String(value)))
  }

  async put(key: string, value: string, seconds: number | undefined) {
    await this.command('SET', this.key(key), value, ...expiry(seconds))
  }

  async putMany(entries: readonly (readonly [string, string])[], seconds: number | undefined) {
    if (entries.length === 0) return
    // One transaction (MULTI … EXEC), sent in one round trip.
    const multi = this.client.multi()
    for (const [key, value] of entries) {
      multi.addCommand(['SET', this.key(key), value, ...expiry(seconds)])
    }
    await multi.exec()
  }

  async add(key: string, value: string, seconds: number | undefined) {
    return (await this.command('SET', this.key(key), value, 'NX', ...expiry(seconds))) !== null
  }

  async increment(key: string, by: number) {
    try {
      return Number(await this.command('INCRBY', this.key(key), String(by)))
    } catch (error) {
      if (/not an integer/i.test(String((error as Error).message))) {
        // Gives the same clear error as the other stores.
        wholeNumber(key, (await this.get(key)) ?? 'null')
      }
      throw error
    }
  }

  async forget(key: string) {
    return Number(await this.command('DEL', this.key(key))) > 0
  }

  async flush() {
    const pattern = `${this.prefix.replace(/[*?[\]\\]/g, '\\$&')}*`
    let cursor = '0'
    do {
      const [next, keys] = (await this.command(
        'SCAN',
        cursor,
        'MATCH',
        pattern,
        'COUNT',
        '1000',
      )) as [string, string[]]
      if (keys.length > 0) await this.command('UNLINK', ...keys)
      cursor = String(next)
    } while (cursor !== '0')
  }

  /** Redis deletes expired keys itself. */
  async prune() {
    return 0
  }

  async acquireLock(name: string, owner: string, seconds: number) {
    const milliseconds = String(Math.max(1, Math.round(seconds * 1000)))
    const result = await this.command(
      'EVAL',
      acquireScript,
      '1',
      this.lockKey(name),
      owner,
      milliseconds,
    )
    return Number(result) === 1
  }

  async releaseLock(name: string, owner: string) {
    return Number(await this.command('EVAL', releaseScript, '1', this.lockKey(name), owner)) === 1
  }

  async forceReleaseLock(name: string) {
    await this.command('DEL', this.lockKey(name))
  }

  async lockOwner(name: string) {
    const owner = await this.command('GET', this.lockKey(name))
    return owner === null ? undefined : String(owner)
  }

  async close() {
    try {
      await this.client.close()
    } catch {
      this.client.destroy()
    }
  }
}

/** `PX <ms>` for a lifetime, nothing for forever. */
function expiry(seconds: number | undefined): string[] {
  return seconds === undefined ? [] : ['PX', String(Math.max(1, Math.round(seconds * 1000)))]
}

/** Where Redis is, for messages (never the password). */
function describe(settings: RedisSettings) {
  if (settings.url) {
    try {
      const url = new URL(settings.url)
      return `${url.hostname}:${url.port || 6379}`
    } catch {
      return 'REDIS_URL (not a valid URL)'
    }
  }
  return `${settings.host ?? '127.0.0.1'}:${settings.port ?? 6379}`
}

/** The `redis` package, as the app installed it. */
async function importRedis(appFolder: string): Promise<CreateClient> {
  const load = async (specifier: string) => {
    const module = (await import(specifier)) as { createClient?: CreateClient }
    if (typeof module.createClient !== 'function') throw new Error('no createClient')
    return module.createClient
  }
  try {
    const require = createRequire(join(appFolder, 'package.json'))
    return await load(pathToFileURL(require.resolve('redis')).href)
  } catch {
    try {
      return await load('redis')
    } catch {
      throw new Error(
        "CACHE_STORE is 'redis', but the package 'redis' is not installed. Run `pnpm add redis` (or `npm install redis`).",
      )
    }
  }
}
