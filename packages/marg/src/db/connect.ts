import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { ConnectionOptions } from 'node:tls'
import { pathToFileURL } from 'node:url'
import {
  CompiledQuery,
  type DatabaseConnection,
  type Dialect,
  type Driver,
  Kysely,
  MysqlDialect,
  PostgresDialect,
  SqliteDialect,
  sql,
} from 'kysely'
import { DatabaseConnectionError, DatabaseError, MissingDatabaseError } from './errors.js'
import type { AnyKysely } from './schema.js'
import {
  type ConnectionSettings,
  describeLocation,
  driverTitle,
  type ServerSettings,
  type SslSettings,
} from './settings.js'
import { parseWallTime, wallTime } from './time-zone.js'

/** How `openDatabase` opens the database. */
export interface OpenOptions {
  /** Called with each query's SQL (with `?` for values) and time. */
  readonly onQuery?: (sql: string, milliseconds: number) => void
  /**
   * `marg/testing`, SQLite in memory: start from this copy of a database (`serialize()`).
   * @internal
   */
  readonly sqliteImage?: Buffer
  /** `marg/testing`: gets the SQLite database when it opens (to copy it). @internal */
  readonly onSqliteOpen?: (database: { serialize(): Buffer }) => void
}

/**
 * Opens a connection pool (Kysely) for the settings. Nothing connects until the first query;
 * `checkConnection` makes one. A SQLite file that does not exist is not created here: that is
 * `createDatabase`'s job (`marg migrate` asks first).
 */
export async function openDatabase(
  settings: ConnectionSettings,
  appFolder: string,
  options: OpenOptions = {},
): Promise<AnyKysely> {
  if (settings.driver === 'sqlite' && settings.file !== ':memory:' && !existsSync(settings.file)) {
    throw missingDatabase(settings)
  }
  const dialect = await createDialect(settings, appFolder, options)
  const { onQuery } = options
  return new Kysely({
    dialect: withClearErrors(dialect, settings),
    ...(onQuery === undefined
      ? {}
      : {
          log: (event) => {
            if (event.level === 'query') onQuery(event.query.sql, event.queryDurationMillis)
          },
        }),
  })
}

/** Connects once (`select 1`), so a wrong host or password shows up now, with a clear message. */
export async function checkConnection(db: AnyKysely) {
  await sql`select 1`.execute(db)
}

/** Creates the database (or the SQLite file) of the settings. */
export async function createDatabase(settings: ConnectionSettings, appFolder: string) {
  if (settings.driver === 'sqlite') {
    if (settings.file === ':memory:') return
    mkdirSync(dirname(settings.file), { recursive: true })
    // An empty file is an empty SQLite database.
    writeFileSync(settings.file, '', { flag: 'a' })
    return
  }
  // Connect without the missing database: PostgreSQL to its `postgres` database, MySQL to none.
  const server: ServerSettings = {
    ...settings,
    database: settings.driver === 'pgsql' ? 'postgres' : '',
  }
  const db = new Kysely<object>({
    dialect: withClearErrors(await createDialect(server, appFolder), server),
  })
  try {
    await sql`create database ${sql.id(settings.database)}`.execute(db)
  } catch (error) {
    if (error instanceof DatabaseError) throw error
    throw new DatabaseError(
      `Marg could not create the ${driverTitle(settings.driver)} database '${settings.database}': ` +
        `${(error as Error).message}. Create it yourself, or use a user that may create databases.`,
    )
  } finally {
    await db.destroy()
  }
}

async function createDialect(
  settings: ConnectionSettings,
  appFolder: string,
  options: OpenOptions = {},
): Promise<Dialect> {
  switch (settings.driver) {
    case 'sqlite': {
      const { default: Database } = await importDriver<typeof import('better-sqlite3')>(
        appFolder,
        'better-sqlite3',
      )
      return new SqliteDialect({
        database: async () => {
          const database =
            options.sqliteImage === undefined
              ? new Database(settings.file, { fileMustExist: settings.file !== ':memory:' })
              : new Database(options.sqliteImage)
          if (settings.foreignKeys) database.pragma('foreign_keys = ON')
          options.onSqliteOpen?.(database)
          return database
        },
      })
    }
    case 'pgsql': {
      const { default: pg } = await importDriver<typeof import('pg')>(appFolder, 'pg')
      const timezone = timeZoneOf(settings)
      // `timestamp` and `date` have no time zone: they hold the app time zone's wall time.
      const asDate = (value: string) => parseWallTime(value, timezone) ?? value
      const parsers: Readonly<Record<number, (value: string) => unknown>> = {
        // bigint (int8) as a number, like PHP's int: ids made by `table.id()` are numbers.
        20: (value) => Number(value),
        1082: asDate, // date
        1114: asDate, // timestamp without time zone
      }
      const pool = new pg.Pool({
        host: settings.host,
        port: settings.port,
        database: settings.database,
        user: settings.username,
        password: settings.password,
        connectionTimeoutMillis: 10_000,
        ...(settings.ssl === undefined ? {} : { ssl: pgTls(settings.ssl) }),
        types: {
          getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
            format !== 'binary' && parsers[oid] !== undefined
              ? parsers[oid]
              : pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser,
        },
      })
      // An idle connection that breaks (the server restarted) must not crash the app.
      pool.on('error', (error) => {
        console.error(`The PostgreSQL connection broke: ${error.message}`)
      })
      return new PostgresDialect({
        pool,
        // `now()` and `timestamptz` work in the app's time zone, whatever the server's is.
        onCreateConnection: async (connection) => {
          await connection.executeQuery(
            CompiledQuery.raw(`select set_config('TimeZone', $1, false)`, [timezone]),
          )
        },
      })
    }
    case 'mysql':
    case 'mariadb': {
      const { default: mysql } = await importDriver<typeof import('mysql2')>(appFolder, 'mysql2')
      const timezone = timeZoneOf(settings)
      return new MysqlDialect({
        pool: mysql.createPool({
          host: settings.host,
          port: settings.port,
          user: settings.username,
          password: settings.password,
          ...(settings.database === '' ? {} : { database: settings.database }),
          connectTimeout: 10_000,
          // An object value is sent as text, never as `key = value` SQL: with the default,
          // `where token = ?` and `{ "token": 1 }` became `token = \`token\` = 1` (always true).
          stringifyObjects: true,
          ...(settings.ssl === undefined || settings.ssl.mode === 'disable'
            ? {}
            : { ssl: mysqlTls(settings.ssl) }),
          // `datetime`, `timestamp` and `date` hold the app time zone's wall time.
          typeCast: (field, next) => {
            if (
              field.type === 'DATETIME' ||
              field.type === 'TIMESTAMP' ||
              field.type === 'DATE' ||
              field.type === 'NEWDATE'
            ) {
              const text = field.string()
              return text === null ? null : (parseWallTime(text, timezone) ?? text)
            }
            return next()
          },
        }),
        // `timestamp` columns and `now()` work in the app's time zone, whatever the server's is.
        onCreateConnection: async (connection) => {
          try {
            await connection.executeQuery(
              CompiledQuery.raw('set time_zone = ?', [
                timezone === 'UTC' || timezone === 'Etc/UTC' ? '+00:00' : timezone,
              ]),
            )
          } catch (error) {
            throw new DatabaseError(
              `${driverTitle(settings.driver)} does not know the time zone '${timezone}' ` +
                '(APP_TIMEZONE). Load its time zone tables (mysql_tzinfo_to_sql), or use ' +
                `APP_TIMEZONE=UTC. (${(error as Error).message})`,
            )
          }
        },
      })
    }
  }
}

/** The app's time zone (`APP_TIMEZONE`): dates are stored as its wall time. */
function timeZoneOf(settings: ConnectionSettings) {
  return settings.timezone ?? 'UTC'
}

/** `pg`'s TLS options for an `sslmode`, like libpq: `require` encrypts, `verify-*` check too. */
function pgTls(ssl: SslSettings): ConnectionOptions | false {
  if (ssl.mode === 'disable') return false
  const ca = ssl.rootCert === undefined ? {} : { ca: readCertificate(ssl.rootCert) }
  if (ssl.mode === 'require') return { ...ca, rejectUnauthorized: false }
  if (ssl.mode === 'verify-ca') {
    return { ...ca, rejectUnauthorized: true, checkServerIdentity: () => undefined }
  }
  return { ...ca, rejectUnauthorized: true }
}

/** `mysql2`'s TLS options for an `sslmode` (MySQL's REQUIRED, VERIFY_CA, VERIFY_IDENTITY). */
function mysqlTls(ssl: SslSettings) {
  const ca = ssl.rootCert === undefined ? {} : { ca: readCertificate(ssl.rootCert) }
  if (ssl.mode === 'require') return { ...ca, rejectUnauthorized: false }
  return { ...ca, rejectUnauthorized: true, verifyIdentity: ssl.mode === 'verify-full' }
}

function readCertificate(file: string) {
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    throw new DatabaseError(
      `Marg cannot read the CA certificate ${file} (sslrootcert / DB_SSLROOTCERT): ${(error as Error).message}`,
    )
  }
}

/** Imports a database driver the way the app sees it (the app installs the drivers). */
async function importDriver<Module>(appFolder: string, name: string): Promise<{ default: Module }> {
  const load = async (specifier: string) => {
    const module = (await import(specifier)) as { default?: Module }
    return { default: (module.default ?? module) as Module }
  }
  try {
    const require = createRequire(join(appFolder, 'package.json'))
    return await load(pathToFileURL(require.resolve(name)).href)
  } catch {
    try {
      return await load(name)
    } catch {
      throw new DatabaseError(
        `The database driver '${name}' is not installed. Run \`pnpm add ${name}\` (or \`npm install ${name}\`).`,
      )
    }
  }
}

/** Wraps the dialect's driver, so a failed connection gives a clear message. */
function withClearErrors(dialect: Dialect, settings: ConnectionSettings): Dialect {
  return {
    createAdapter: () => dialect.createAdapter(),
    createIntrospector: (db) => dialect.createIntrospector(db),
    createQueryCompiler: () => dialect.createQueryCompiler(),
    createDriver: () => {
      const driver = dialect.createDriver()
      return new Proxy(driver, {
        get(target, property, receiver) {
          const value = Reflect.get(target, property, receiver)
          if (property !== 'acquireConnection' && property !== 'init') {
            return typeof value === 'function' ? value.bind(target) : value
          }
          return async (...args: unknown[]) => {
            let result: unknown
            try {
              result = await (value as (...args: unknown[]) => Promise<unknown>).apply(target, args)
            } catch (error) {
              throw connectionError(error, settings)
            }
            return property === 'acquireConnection'
              ? withPlainDates(result as DatabaseConnection, timeZoneOf(settings))
              : result
          }
        },
      }) as Driver
    },
  }
}

/**
 * A connection that sends every `Date` value as the app time zone's wall time
 * (`2026-12-10 09:30:00`), the same text on every database, so neither the server's time zone nor
 * Node's changes what is stored (`DB.kysely()` too, not only models).
 */
function withPlainDates(connection: DatabaseConnection, timezone: string): DatabaseConnection {
  let wrapped = plainDateConnections.get(connection)
  if (wrapped !== undefined) return wrapped
  const plain = (query: CompiledQuery): CompiledQuery =>
    query.parameters.some((value) => value instanceof Date)
      ? {
          ...query,
          parameters: query.parameters.map((value) =>
            value instanceof Date && !Number.isNaN(value.getTime())
              ? wallTime(value, timezone, true)
              : value,
          ),
        }
      : query
  // Kysely sets its own `executeQuery` (for query logging) on the connection it gets: that lands
  // here, in front of these, and the driver's own connection is left as it is.
  const own: Record<string | symbol, unknown> = {
    executeQuery: (query: CompiledQuery, ...rest: unknown[]) =>
      (connection.executeQuery as (...args: unknown[]) => unknown).call(
        connection,
        plain(query),
        ...rest,
      ),
    streamQuery: (query: CompiledQuery, ...rest: unknown[]) =>
      (connection.streamQuery as (...args: unknown[]) => unknown).call(
        connection,
        plain(query),
        ...rest,
      ),
  }
  wrapped = new Proxy(connection, {
    get(target, property) {
      if (Object.hasOwn(own, property)) return own[property]
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    },
    set(_, property, value) {
      own[property] = value
      return true
    },
  })
  plainDateConnections.set(connection, wrapped)
  return wrapped
}

/** One wrapper per driver connection, so Kysely sees the same connection each time. */
const plainDateConnections = new WeakMap<DatabaseConnection, DatabaseConnection>()

/** Turns a driver's connection error into a message that says what to check in `.env`. */
export function connectionError(error: unknown, settings: ConnectionSettings): unknown {
  if (error instanceof DatabaseError) return error
  const codes = errorCodes(error)
  const has = (...wanted: string[]) => wanted.some((code) => codes.includes(code))
  const title = driverTitle(settings.driver)

  if (settings.driver === 'sqlite') {
    if (has('SQLITE_CANTOPEN')) return missingDatabase(settings)
    return error
  }
  if (has('3D000', 'ER_BAD_DB_ERROR')) return missingDatabase(settings)

  const where = `the ${title} database ${describeLocation(settings)}`
  const keys = (...names: string[]) =>
    settings.fromUrl ? 'DATABASE_URL' : ['DB_CONNECTION', ...names].join(', ')
  let reason: string
  let advice: string
  if (has('ECONNREFUSED')) {
    reason = 'nothing answers there (connection refused)'
    advice = `Is the ${title} server running? Check ${keys('DB_HOST', 'DB_PORT')} in .env.`
  } else if (has('ENOTFOUND', 'EAI_AGAIN')) {
    reason = `the host '${settings.host}' was not found`
    advice = `Check ${keys('DB_HOST')} in .env.`
  } else if (
    has('ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH') ||
    /timeout/i.test(String((error as Error)?.message))
  ) {
    reason = 'the server did not answer in time'
    advice = `Is the ${title} server running and reachable? Check ${keys('DB_HOST', 'DB_PORT')} in .env.`
  } else if (has('28P01', '28000', 'ER_ACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR')) {
    reason = `the server refused the user '${settings.username}'`
    advice = `Check ${keys('DB_USERNAME', 'DB_PASSWORD')} in .env.`
  } else {
    return error
  }
  return new DatabaseConnectionError(`Marg cannot connect to ${where}: ${reason}.\n${advice}`, {
    cause: error,
  })
}

function missingDatabase(settings: ConnectionSettings) {
  const what =
    settings.driver === 'sqlite'
      ? `The SQLite database file ${settings.fileName}`
      : `The ${driverTitle(settings.driver)} database ${describeLocation(settings)}`
  return new MissingDatabaseError(what)
}

/** The error codes of an error and the errors inside it (Node gives several for localhost). */
function errorCodes(error: unknown): string[] {
  if (typeof error !== 'object' || error === null) return []
  const codes: string[] = []
  const { code, errors, cause } = error as { code?: unknown; errors?: unknown; cause?: unknown }
  if (typeof code === 'string') codes.push(code)
  if (Array.isArray(errors)) for (const inner of errors) codes.push(...errorCodes(inner))
  if (cause !== undefined && cause !== error) codes.push(...errorCodes(cause))
  return codes
}
