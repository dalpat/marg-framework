import { isAbsolute, relative, resolve } from 'node:path'
import { DatabaseConfigError } from './errors.js'

/** The databases Marg supports. Set one with `DB_CONNECTION` in `.env`. */
export type DatabaseDriver = 'sqlite' | 'pgsql' | 'mysql' | 'mariadb'

export const databaseDrivers: readonly DatabaseDriver[] = ['sqlite', 'pgsql', 'mysql', 'mariadb']

/** The SQL family of a driver: MariaDB speaks MySQL's SQL. */
export type SqlFamily = 'sqlite' | 'pgsql' | 'mysql'

export function sqlFamily(driver: DatabaseDriver): SqlFamily {
  return driver === 'mariadb' ? 'mysql' : driver
}

/**
 * One connection in `config/database.ts`, as the app writes it. Every value comes from `.env`
 * there, so Marg only checks what it gets.
 */
export interface ConnectionConfig {
  readonly driver: string
  /** A full connection string (`DATABASE_URL`). When set, its parts win over the other values. */
  readonly url?: string | undefined
  /** The database name, or for SQLite the file (relative to the app folder) or `:memory:`. */
  readonly database?: string | undefined
  readonly host?: string | undefined
  readonly port?: number | undefined
  readonly username?: string | undefined
  readonly password?: string | undefined
  /** SQLite only: check foreign keys (`DB_FOREIGN_KEYS`, default true). */
  readonly foreignKeys?: boolean | undefined
}

/** `Config.database`: the connection to use and every connection the app knows. */
export interface DatabaseConfig {
  /** The name of the connection to use (`DB_CONNECTION`). */
  readonly default: string
  readonly connections: Readonly<Record<string, ConnectionConfig>>
}

interface SettingsBase {
  /** The connection name in `config/database.ts`, like `pgsql`. */
  readonly connection: string
  /** The values came from `DATABASE_URL`, so messages point there. */
  readonly fromUrl: boolean
}

export interface SqliteSettings extends SettingsBase {
  readonly driver: 'sqlite'
  /** The absolute path of the database file, or `:memory:`. */
  readonly file: string
  /** The file as the user knows it: relative to the app folder when it is inside. */
  readonly fileName: string
  readonly foreignKeys: boolean
}

export interface ServerSettings extends SettingsBase {
  readonly driver: 'pgsql' | 'mysql' | 'mariadb'
  readonly host: string
  readonly port: number
  readonly database: string
  readonly username: string
  readonly password: string
}

/** Everything Marg needs to connect: checked, with the URL parsed and paths made absolute. */
export type ConnectionSettings = SqliteSettings | ServerSettings

/** Laravel's defaults, used for what a connection leaves out. */
const defaultPorts = { pgsql: 5432, mysql: 3306, mariadb: 3306 } as const

const urlSchemes: Readonly<Record<string, DatabaseDriver>> = {
  sqlite: 'sqlite',
  postgres: 'pgsql',
  postgresql: 'pgsql',
  pgsql: 'pgsql',
  mysql: 'mysql',
  mariadb: 'mariadb',
}

/** A readable name for messages. */
export function driverTitle(driver: DatabaseDriver) {
  return { sqlite: 'SQLite', pgsql: 'PostgreSQL', mysql: 'MySQL', mariadb: 'MariaDB' }[driver]
}

/**
 * Reads the connection to use from `Config.database` (`config/database.ts`). Relative SQLite
 * paths are relative to `appFolder`. `DATABASE_URL`, when set, wins over the `DB_*` parts (like
 * Laravel's `url` option); its scheme also decides the driver.
 */
export function readConnectionSettings(database: unknown, appFolder: string): ConnectionSettings {
  if (database === undefined) {
    throw new DatabaseConfigError([
      'The app has no config/database.ts. Add it (a new app has one), and list it in ' +
        "config/index.ts: export { default as database } from './database.js'",
    ])
  }
  const config = database as Partial<DatabaseConfig>
  const connections = config.connections ?? {}
  const name = config.default
  if (typeof name !== 'string' || !(name in connections)) {
    const known = Object.keys(connections).join(', ') || 'none'
    throw new DatabaseConfigError([
      `DB_CONNECTION is '${String(name)}', but config/database.ts has no connection with that name. ` +
        `Use one of: ${known}`,
    ])
  }
  return connectionSettings(name, connections[name] as ConnectionConfig, appFolder)
}

function connectionSettings(
  connection: string,
  config: ConnectionConfig,
  appFolder: string,
): ConnectionSettings {
  const problems: string[] = []
  let driver = config.driver as DatabaseDriver
  if (!databaseDrivers.includes(driver)) {
    throw new DatabaseConfigError([
      `The connection '${connection}' has the driver '${String(config.driver)}'. ` +
        `Use one of: ${databaseDrivers.join(', ')} (config/database.ts)`,
    ])
  }

  const url = config.url === undefined || config.url === '' ? undefined : parseUrl(config.url)
  if (url !== undefined && 'problem' in url) throw new DatabaseConfigError([url.problem])
  if (url !== undefined) driver = url.driver
  const fromUrl = url !== undefined

  if (driver === 'sqlite') {
    const database = url?.database ?? config.database ?? 'database/database.sqlite'
    const file = database === ':memory:' ? database : resolve(appFolder, database)
    const fromApp = relative(appFolder, file)
    const fileName =
      file === ':memory:' || fromApp.startsWith('..') || isAbsolute(fromApp) ? file : fromApp
    return { connection, driver, fromUrl, file, fileName, foreignKeys: config.foreignKeys ?? true }
  }

  const port = url?.port ?? config.port ?? defaultPorts[driver]
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    problems.push(`DB_PORT must be a port number from 1 to 65535, got ${JSON.stringify(port)}`)
  }
  const databaseName = url?.database ?? config.database
  if (databaseName === undefined || databaseName === '') {
    problems.push(
      fromUrl
        ? 'DATABASE_URL has no database name: add it at the end, like postgres://user:password@host:5432/my_app'
        : 'DB_DATABASE is not set: give the database name',
    )
  }
  if (problems.length > 0) throw new DatabaseConfigError(problems)
  return {
    connection,
    driver,
    fromUrl,
    host: url?.host ?? config.host ?? '127.0.0.1',
    port,
    database: databaseName as string,
    username: url?.username ?? config.username ?? 'root',
    password: url?.password ?? config.password ?? '',
  }
}

interface ParsedUrl {
  driver: DatabaseDriver
  host?: string
  port?: number
  database?: string
  username?: string
  password?: string
}

/**
 * Parses `DATABASE_URL`: `postgres://user:password@host:5432/name`, `mysql://…`, `mariadb://…`,
 * `sqlite:database/database.sqlite`, `sqlite:///absolute/path.sqlite` or `sqlite::memory:`.
 * Parts the URL leaves out come from the `DB_*` values.
 */
export function parseUrl(url: string): ParsedUrl | { problem: string } {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase()
  const driver = scheme === undefined ? undefined : urlSchemes[scheme]
  if (driver === undefined) {
    return {
      problem:
        `DATABASE_URL must start with sqlite:, postgres://, mysql:// or mariadb://, ` +
        `got '${hidePassword(url)}'`,
    }
  }
  if (driver === 'sqlite') {
    let path = url.slice('sqlite:'.length)
    if (path.startsWith('//')) path = path.slice(2)
    return path === '' ? { driver } : { driver, database: decodeURIComponent(path) }
  }

  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { problem: `DATABASE_URL is not a valid URL: '${hidePassword(url)}'` }
  }
  const result: ParsedUrl = { driver }
  if (parsed.hostname !== '') result.host = parsed.hostname.replace(/^\[(.*)\]$/, '$1')
  if (parsed.port !== '') result.port = Number(parsed.port)
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''))
  if (database !== '') result.database = database
  if (parsed.username !== '') result.username = decodeURIComponent(parsed.username)
  if (parsed.password !== '') result.password = decodeURIComponent(parsed.password)
  return result
}

/** The URL with its password replaced by `***`, for messages. */
function hidePassword(url: string) {
  return url.replace(/(\/\/[^:/@]*:)[^@/]*@/, '$1***@')
}

/** Where the database is, for messages: `'shop' at 127.0.0.1:5432`, or the SQLite file. */
export function describeLocation(settings: ConnectionSettings) {
  return settings.driver === 'sqlite'
    ? settings.fileName
    : `'${settings.database}' at ${settings.host}:${settings.port}`
}
