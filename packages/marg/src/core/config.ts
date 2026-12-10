import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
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

/** The `app` section Marg itself uses. An app's `config/app.ts` may add more. */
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

/** Marg's defaults for the `app` section, used for each key the app does not set itself. */
const appDefaults: { [Key in keyof FrameworkConfig['app']]: (env: Env) => unknown } = {
  name: (env) => env.string('APP_NAME', 'Marg'),
  env: (env) => env.string('APP_ENV', 'production'),
  debug: (env) => env.boolean('APP_DEBUG', false),
  port: (env) => env.integer('PORT', 3000),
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

  const app: Record<string, unknown> = { ...config.app }
  for (const [key, readDefault] of Object.entries(appDefaults)) {
    if (app[key] !== undefined) continue
    const defaultProblems: string[] = []
    app[key] = readDefault(createEnv(variables, defaultProblems))
    problems.push(...defaultProblems.map((problem) => `${problem} (Marg's default for app.${key})`))
  }
  if (!isPort(app.port)) {
    problems.push(
      `app.port must be an integer from 0 to 65535, got ${JSON.stringify(app.port)} (config/app.ts)`,
    )
  }
  config.app = app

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

function isPort(value: unknown) {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 65535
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
