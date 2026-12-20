import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { timeZoneProblem } from '../db/time-zone.js'
import { type LogSettings, logSettingsProblems } from '../log/settings.js'
import { corsDefaults, corsProblems } from './cors.js'
import type { AppCode } from './discovery.js'
import { createEnv, type Env, type EnvironmentVariables } from './env.js'
import { createFacade } from './facade.js'

const configFileMark = Symbol.for('marg.configFile')

/** What a config file exports: made by `defineConfig()`. */
export interface ConfigFile<Values extends object> {
  readonly [configFileMark]: true
  /** Reads the values from the environment. Marg calls this once per app start. */
  readonly read: (env: Env) => Values
}

/**
 * Describes one config file. The values come from `.env` through the typed readers on `env`.
 *
 * ```ts
 * // config/app.ts
 * import { defineConfig } from 'marg/core'
 *
 * export default defineConfig((env) => ({
 *   name: env.string('APP_NAME', 'Marg'),
 *   port: env.integer('PORT', 3000),
 * }))
 * ```
 */
export function defineConfig<Values extends object>(
  read: (env: Env) => Values,
): ConfigFile<Values> {
  return { [configFileMark]: true, read }
}

function isConfigFile(value: unknown): value is ConfigFile<object> {
  return typeof value === 'object' && value !== null && configFileMark in value
}

/**
 * The types of the app's config files. The app adds them in `config/index.ts`, which lists every
 * config file (one line each):
 *
 * ```ts
 * // config/index.ts
 * export { default as app } from './app.js'
 * export { default as services } from './services.js'
 *
 * declare module 'marg/core' {
 *   interface ConfigFiles extends ConfigFilesIn<typeof import('./index.js')> {}
 * }
 * ```
 */
// biome-ignore lint/suspicious/noEmptyInterface: the app adds its config files to this interface.
export interface ConfigFiles {}

/** The value types of the config files exported by a module, by export name. */
export type ConfigFilesIn<Exports> = {
  [Name in keyof Exports as Exports[Name] extends ConfigFile<object>
    ? Name
    : never]: Exports[Name] extends ConfigFile<infer Values> ? Values : never
}

/**
 * The sections Marg itself uses, with defaults from `.env`. An app's config file of the same name
 * (`config/app.ts`) may set these keys and add more.
 */
export interface FrameworkConfig {
  app: {
    /** `APP_NAME`, default `'Marg'`. */
    name: string
    /** `APP_ENV`: `'local'`, `'production'`, … Default `'production'`. */
    env: string
    /** `APP_DEBUG`, default `false`. */
    debug: boolean
    /** `PORT`, default `3000`. */
    port: number
    /**
     * `APP_URL`: where the app is, like `https://example.com`. Default `http://localhost:<PORT>`.
     * `/api` requests from this site use the session cookie (the app's own frontend).
     */
    url: string
    /**
     * `APP_KEY`: the secret that signs cookies (`base64:…`, made by `marg key:generate`). Sessions
     * need it.
     */
    key: string | undefined
    /**
     * `APP_TIMEZONE`, default `'UTC'` (like Laravel): dates are stored as this time zone's wall
     * time, `2026-12-10 09:30:00`, the same on every database.
     */
    timezone: string
    /**
     * `TRUSTED_PROXIES`: the proxies (load balancers) whose `X-Forwarded-For`, `-Proto` and
     * `-Host` headers count, like Laravel's TrustProxies. Default: none. `*`: the proxy that
     * connects to the app; or IP addresses and ranges (`10.0.0.0/8`), `loopback`, `uniquelocal`.
     */
    trustedProxies: string[]
    /**
     * `TRUSTED_HOSTS`: more hosts whose links `route()` may make from the request (`APP_URL`'s
     * host and subdomains, and `STATEFUL_DOMAINS`, always count). `*.example.com` takes the
     * subdomains too. Other hosts get `APP_URL`.
     */
    trustedHosts: string[]
  }
  hashing: {
    /** `BCRYPT_ROUNDS`, default `12`: the bcrypt cost of new password hashes. */
    rounds: number
  }
  cache: {
    /**
     * `CACHE_STORE`: the store `Cache` uses: `database` (the `cache` table), `memory` (this
     * process only; tests) or `redis`. Default `memory` (a new app's config/cache.ts: `database`).
     */
    default: string
    /** `CACHE_LIMITER`: the store `RateLimiter` counts in. Default: the `CACHE_STORE`. */
    limiter: string
    /** `CACHE_PREFIX`: the start of every Redis key. Default: the app name, like `marg_cache_`. */
    prefix: string
    /** The Redis server: `REDIS_URL`, or `REDIS_HOST`, `REDIS_PORT`, `REDIS_USERNAME`, `REDIS_PASSWORD`, `REDIS_DB`. */
    redis: {
      url: string | undefined
      host: string
      port: number
      username: string | undefined
      password: string | undefined
      database: number
    }
  }
  /**
   * CORS: which other sites' pages may call the API (config/cors.ts). Only for `paths`; the
   * app's own frontend is on the same site and needs none.
   */
  cors: {
    /** The paths that get CORS, like Laravel's: `['api/*']` (default). `[]` turns it off. */
    paths: string[]
    /** `CORS_ALLOWED_ORIGINS`: the sites that may call, like `https://app.example`. Default `['*']`. */
    origins: string[]
    /** Regular expressions for more sites: `['^https://.*\\.example\\.com$']`. Default `[]`. */
    originPatterns: string[]
    /** The methods allowed. Default `['*']`: the one the browser asks for. */
    methods: string[]
    /** The request headers allowed. Default `['*']`: the ones the browser asks for. */
    headers: string[]
    /** Response headers the other site's JavaScript may read. Default `[]`. */
    exposedHeaders: string[]
    /** Seconds a browser may keep a preflight answer. Default: not set. */
    maxAge: number | undefined
    /**
     * Send cookies with cross-site requests. Default `false`: other sites use Bearer tokens.
     * `true` needs `origins` to list the sites (not `*`).
     */
    credentials: boolean
  }
  /** Logging. From `.env` only: an app needs no config file for it. */
  log: {
    /** `LOG_LEVEL`: `debug`, `info`, `notice`, `warning`, `error`, … Default `debug` when `APP_ENV=local`, else `info`. */
    level: string
    /** `LOG_FORMAT`: `text` (default) or `json`. */
    format: string
    /** `LOG_CHANNEL`: `stderr` (default), `stdout` and/or `daily` (comma list). */
    channels: string[]
    /** `LOG_DAILY_DAYS`: daily files to keep (default 14). */
    dailyDays: number
  }
}

/** A value that cannot be changed, down to the last nested property. */
export type ReadonlyDeep<Value> = Value extends (...args: never[]) => unknown
  ? Value
  : Value extends readonly (infer Item)[]
    ? readonly ReadonlyDeep<Item>[]
    : Value extends object
      ? { readonly [Key in keyof Value]: ReadonlyDeep<Value[Key]> }
      : Value

/** Section by section: the app's values, with Marg's defaults for what the app leaves out. */
type MergedConfig = {
  [Section in keyof FrameworkConfig | keyof ConfigFiles]: Section extends keyof ConfigFiles
    ? Section extends keyof FrameworkConfig
      ? Omit<FrameworkConfig[Section], keyof ConfigFiles[Section]> & ConfigFiles[Section]
      : ConfigFiles[Section]
    : Section extends keyof FrameworkConfig
      ? FrameworkConfig[Section]
      : never
}

/** The loaded config, as `Config` gives it: one property per file in `config/`. */
export type LoadedConfig = ReadonlyDeep<MergedConfig>

/** Where `Config` finds the loaded config in the running app. */
export const loadedConfigToken = Symbol.for('marg.loadedConfig')

/**
 * The app's config: one property per file in `config/`, fully typed and read-only.
 *
 * ```ts
 * import { Config } from 'marg/core'
 *
 * Config.app.name // from config/app.ts
 * ```
 */
export const Config: LoadedConfig = createFacade<LoadedConfig>('Config', loadedConfigToken)

/** The app cannot start because of bad or missing config values. Lists every problem. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError'

  constructor(readonly problems: readonly string[]) {
    const count = problems.length === 1 ? 'a problem' : `${problems.length} problems`
    super(
      [
        `The app cannot start: the config has ${count}.`,
        ...problems.map((problem) => `  - ${problem}`),
        'Set the values in .env (or as environment variables), or fix the config files.',
      ].join('\n'),
    )
  }
}

/** Marg's defaults for its own sections, used for each key the app does not set itself. */
const frameworkDefaults: {
  [Section in keyof FrameworkConfig]: {
    [Key in keyof FrameworkConfig[Section]]-?: (env: Env) => unknown
  }
} = {
  app: {
    name: (env) => env.string('APP_NAME', 'Marg'),
    env: (env) => env.string('APP_ENV', 'production'),
    debug: (env) => env.boolean('APP_DEBUG', false),
    port: (env) => env.integer('PORT', 3000),
    // Not set: http://localhost:<port> (filled in after the app's config/app.ts is read).
    url: (env) => env.string('APP_URL'),
    key: (env) => env.string('APP_KEY'),
    timezone: (env) => env.string('APP_TIMEZONE', 'UTC'),
    trustedProxies: (env) => env.list('TRUSTED_PROXIES', []),
    trustedHosts: (env) => env.list('TRUSTED_HOSTS', []),
  },
  hashing: {
    rounds: (env) => env.integer('BCRYPT_ROUNDS', 12),
  },
  cache: {
    default: (env) => env.string('CACHE_STORE', 'memory'),
    // Not set: the default store (filled in after the app's config/cache.ts is read).
    limiter: (env) => env.string('CACHE_LIMITER'),
    prefix: (env) => env.string('CACHE_PREFIX', `${slug(env.string('APP_NAME', 'Marg'))}_cache_`),
    redis: (env) => ({
      url: env.string('REDIS_URL'),
      host: env.string('REDIS_HOST', '127.0.0.1'),
      port: env.integer('REDIS_PORT', 6379),
      username: env.string('REDIS_USERNAME'),
      password: env.string('REDIS_PASSWORD'),
      database: env.integer('REDIS_DB', 0),
    }),
  },
  cors: corsDefaults,
  log: {
    level: (env) =>
      env.string('LOG_LEVEL', env.string('APP_ENV', 'production') === 'local' ? 'debug' : 'info'),
    format: (env) => env.string('LOG_FORMAT', 'text'),
    channels: (env) => env.list('LOG_CHANNEL', ['stderr']),
    dailyDays: (env) => env.integer('LOG_DAILY_DAYS', 14),
  },
}

/**
 * Loads every file in `config/` (`config/app.ts` becomes `Config.app`). Problems in every file
 * are collected first, then reported in one `ConfigError`. The result is deeply frozen.
 */
export async function loadConfig(
  code: AppCode,
  variables: EnvironmentVariables = process.env,
): Promise<LoadedConfig> {
  const files = await importConfigFiles(code)
  const problems: string[] = [...files.problems]
  const config: Record<string, object> = {}

  for (const { name, file } of files.configFiles) {
    const fileProblems: string[] = []
    let values: unknown
    try {
      values = file.read(createEnv(variables, fileProblems))
    } catch (error) {
      throw new Error(`config/${name}.ts failed while it was loading.`, {
        cause: error,
      })
    }
    if (typeof values !== 'object' || values === null || values instanceof Promise) {
      problems.push(
        `config/${name}.ts must return an object: \`defineConfig((env) => ({ … }))\` (not async)`,
      )
      continue
    }
    problems.push(...fileProblems.map((problem) => `${problem} (config/${name}.ts)`))
    config[name] = values
  }

  for (const [section, defaults] of Object.entries(frameworkDefaults)) {
    const values: Record<string, unknown> = { ...config[section] }
    for (const [key, readDefault] of Object.entries(defaults)) {
      if (values[key] !== undefined) continue
      const defaultProblems: string[] = []
      values[key] = readDefault(createEnv(variables, defaultProblems))
      problems.push(
        ...defaultProblems.map((problem) => `${problem} (Marg's default for ${section}.${key})`),
      )
    }
    config[section] = values
  }
  const { app, hashing, cache, cors, log } = config as Record<string, Record<string, unknown>>
  if (!isPort(app?.port)) {
    problems.push(
      `app.port must be an integer from 0 to 65535, got ${JSON.stringify(app?.port)} (config/app.ts)`,
    )
  }
  if (app !== undefined && app.url === undefined && isPort(app.port)) {
    app.url = `http://localhost:${app.port}`
  }
  if (isPort(app?.port) && !isHttpUrl(app?.url)) {
    problems.push(
      `app.url (APP_URL) must be the app's address, like http://localhost:3000, got ${JSON.stringify(app?.url)} (config/app.ts)`,
    )
  }
  if (app !== undefined) {
    const zoneProblem = timeZoneProblem(app.timezone)
    if (zoneProblem !== undefined) problems.push(`${zoneProblem} (config/app.ts)`)
    if (
      !Array.isArray(app.trustedHosts) ||
      app.trustedHosts.some((host) => typeof host !== 'string')
    ) {
      problems.push(
        `app.trustedHosts (TRUSTED_HOSTS) must be a list of hosts, like ['example.com', '*.example.com'], got ${JSON.stringify(app.trustedHosts)} (config/app.ts)`,
      )
    }
    if (!Array.isArray(app.trustedProxies)) {
      problems.push(
        `app.trustedProxies (TRUSTED_PROXIES) must be a list, got ${JSON.stringify(app.trustedProxies)} (config/app.ts)`,
      )
    }
  }
  const rounds = hashing?.rounds
  if (!Number.isInteger(rounds) || (rounds as number) < 4 || (rounds as number) > 31) {
    problems.push(
      `hashing.rounds (BCRYPT_ROUNDS) must be an integer from 4 to 31, got ${JSON.stringify(rounds)}`,
    )
  }
  if (cache !== undefined) cache.limiter ??= cache.default
  for (const [key, variable] of [
    ['default', 'CACHE_STORE'],
    ['limiter', 'CACHE_LIMITER'],
  ] as const) {
    if (!cacheStores.includes(cache?.[key] as string)) {
      problems.push(
        `cache.${key} (${variable}) must be ${cacheStores.join(', ')}, got ${JSON.stringify(cache?.[key])}`,
      )
    }
  }
  problems.push(...corsProblems(cors ?? {}))
  problems.push(...logSettingsProblems(log as Partial<LogSettings> | undefined))

  if (problems.length > 0) throw new ConfigError(unique(problems))
  return deepFreeze(config) as LoadedConfig
}

/** Imports `config/*`, checks each file and that `config/index` lists it (for its types). */
async function importConfigFiles(code: AppCode) {
  const folder = join(code.directory, 'config')
  const configFiles: { name: string; file: ConfigFile<object> }[] = []
  const problems: string[] = []
  if (!existsSync(folder)) return { configFiles, problems }

  const names = (await readdir(folder, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(code.extension))
    .filter((entry) => !entry.name.endsWith(`.d${code.extension}`))
    .map((entry) => entry.name.slice(0, -code.extension.length))
    .filter((name) => name !== 'index')
    .sort()

  for (const name of names) {
    // Messages name the TypeScript source, also when the compiled .js runs.
    const path = `config/${name}.ts`
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) {
      problems.push(`${path}: a config file name must be a valid name, like mail or mailSettings`)
      continue
    }
    const { default: file }: { default?: unknown } = await import(
      pathToFileURL(join(folder, `${name}${code.extension}`)).href
    )
    if (!isConfigFile(file)) {
      problems.push(`${path} must end with \`export default defineConfig((env) => ({ … }))\``)
      continue
    }
    configFiles.push({ name, file })
  }

  if (configFiles.length > 0) {
    const index = join(folder, `index${code.extension}`)
    const listed: Record<string, unknown> = existsSync(index)
      ? await import(pathToFileURL(index).href)
      : {}
    for (const { name, file } of configFiles) {
      if (listed[name] !== file) {
        problems.push(
          `config/${name}.ts is not listed in config/index.ts, so \`Config.${name}\` has no types. ` +
            `Add this line to config/index.ts: export { default as ${name} } from './${name}.js'`,
        )
      }
    }
  }
  return { configFiles, problems }
}

/** The cache stores Marg has (`CACHE_STORE`). */
const cacheStores = ['database', 'memory', 'redis']

/** `My App` → `my_app`, like Laravel's `Str::slug($name, '_')`. */
function slug(text: string) {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'marg'
  )
}

function isPort(value: unknown) {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 65535
}

function isHttpUrl(value: unknown) {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.host !== ''
  } catch {
    return false
  }
}

/** Freezes plain objects and arrays, all the way down. */
function deepFreeze<Value>(value: Value): Value {
  if (Array.isArray(value) || isPlainObject(value)) {
    for (const item of Object.values(value)) deepFreeze(item)
    Object.freeze(value)
  }
  return value
}

function isPlainObject(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function unique<Item>(items: readonly Item[]) {
  return [...new Set(items)]
}
