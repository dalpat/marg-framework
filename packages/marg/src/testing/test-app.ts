import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { INestApplication } from '@nestjs/common'
import { sql } from 'kysely'
import { type AuthRuntime, authRuntimeToken } from '../auth/request-auth.js'
import type { TimeUnit } from '../cache/lifetime.js'
import { lifetimeSeconds } from '../cache/lifetime.js'
import { appCodeToken } from '../core/app-code.js'
import { findAppFolder } from '../core/app-folder.js'
import { type Clock, clockToken } from '../core/clock.js'
import type { AppCode } from '../core/discovery.js'
import { type ErrorClass, ErrorHandler, errorClassName, messageOf } from '../core/errors.js'
import { type RunningApp, startAppWith } from '../core/start-app.js'
import { DatabaseManager } from '../db/manager.js'
import type { AnyKysely } from '../db/schema.js'
import { testAppUrlToken } from '../http/route-url.js'
import { type LoggedLine, LogManager } from '../log/logger.js'
import { camelCase } from '../orm/naming.js'
import { findSeeder, runSeeder, type Seeder } from '../orm/seeder.js'
import {
  columnOf,
  rowToAttributes,
  type TableInfo,
  tableInfoByName,
  tableName,
  writeValue,
} from '../orm/table-info.js'
import type { Attributes, TableName } from '../orm/types.js'
import { assertionError } from './assertion-error.js'
import { prepareEnvironment, testingStart } from './environment.js'
import { type AppContext, actingAsHook, type ModelWithId, TestClient } from './test-client.js'

/** A table of the app (any name, when the app has no `database/types.ts`). */
export type TestTable = [TableName] extends [never] ? string : TableName

/** Column values to look for: `{ title: 'Hi', userId: user.id }` (camelCase, like models). */
export type TestRow<T> = T extends TableName
  ? Partial<Attributes<T>>
  : Readonly<Record<string, unknown>>

/** How far `travel()` moves the clock: `'25 hours'`, `'2 days'`, `'-1 week'`. */
export type Duration = `${number} ${TimeUnit}`

/** Server errors kept per request, for failure messages. */
const serverErrorLevels = new Set(['error', 'critical', 'alert', 'emergency'])

/**
 * The app of one test: started for the test, in its own database transaction (undone after the
 * test), with its own cache, sessions and clock. It sends requests like a browser (see
 * `TestClient`), and has checks for the database, plus time travel and seeding.
 *
 * ```ts
 * test('a user can create a post', async ({ app }) => {
 *   const user = await User.factory().create()
 *   const response = await app.actingAs(user).postJson('/api/posts', { title: 'Hi' })
 *   response.assertCreated()
 *   await app.assertDatabaseHas('posts', { title: 'Hi' })
 * })
 * ```
 */
export class TestApp extends TestClient {
  /** @internal */
  constructor(
    context: AppContext,
    private readonly running: RunningApp,
  ) {
    super(context)
  }

  /** Starts the app in `appFolder` for one test. @internal */
  static async start(appFolder: string): Promise<TestApp> {
    const code: AppCode = { directory: appFolder, extension: '.ts' }
    const environment = prepareEnvironment(findAppFolder(appFolder))
    const { app, facades } = await startAppWith(
      join(appFolder, 'bootstrap', 'app.ts'),
      { port: 0, host: '127.0.0.1' },
      testingStart(code, findAppFolder(appFolder), environment),
    )
    try {
      const database = facades.boundValue(DatabaseManager) as DatabaseManager
      if (database.settings !== undefined) await database.beginTestTransaction()
      const errors = new Map<string, LoggedLine[]>()
      const logger = facades.boundValue(LogManager) as LogManager
      logger.listen((line) => {
        if (line.requestId === undefined || !serverErrorLevels.has(line.level)) return
        errors.set(line.requestId, [...(errors.get(line.requestId) ?? []), line])
      })
      const clock = facades.boundValue(clockToken) as Clock
      const handler = facades.boundValue(ErrorHandler) as ErrorHandler
      const context: AppContext = {
        url: app.url.replace('localhost', '127.0.0.1'),
        facades,
        now: () => clock.time(),
        // What the app logged for the request, and what `fakeErrors()` recorded instead.
        serverErrors: (requestId) =>
          requestId === null
            ? []
            : [...(errors.get(requestId) ?? []), ...fakedLines(handler, requestId)],
        clients: new Map(),
        secret: randomBytes(16).toString('hex'),
      }
      // route() in the test gives this app's URL, as the app does in its answers.
      facades.bind(testAppUrlToken, context.url)
      const runtime = facades.boundValue(authRuntimeToken) as AuthRuntime
      runtime.actingAs = actingAsHook(context)
      return new TestApp(context, app)
    } catch (error) {
      await app.close()
      throw error
    }
  }

  /** The app's URL, like `http://127.0.0.1:41234`. */
  get url(): string {
    return this.context.url
  }

  /** The Nest app underneath, for anything Marg does not cover: `app.nest.get(PostService)`. */
  get nest(): INestApplication {
    return this.running.nest
  }

  /** A second browser on the same app: its own cookies, headers and `actingAs()`. */
  newBrowser(): TestClient {
    return new TestClient(this.context)
  }

  // ----- Database -----

  /** Checks that the table has a row with these values. */
  async assertDatabaseHas<T extends TestTable>(table: T, values: TestRow<T>): Promise<void> {
    if ((await this.countRows(table, values)) > 0) return
    throw assertionError(
      `Expected a row in '${table}' with ${show(values)}, but there is none.\n\n` +
        (await this.someRows(table)),
    )
  }

  /** Checks that the table has no row with these values. */
  async assertDatabaseMissing<T extends TestTable>(table: T, values: TestRow<T>): Promise<void> {
    const count = await this.countRows(table, values)
    if (count === 0) return
    throw assertionError(
      `Expected no row in '${table}' with ${show(values)}, but there ${count === 1 ? 'is 1' : `are ${count}`}.`,
    )
  }

  /** Checks how many rows the table has. */
  async assertDatabaseCount(table: TestTable, count: number): Promise<void> {
    const actual = await this.countRows(table, {})
    if (actual === count) return
    throw assertionError(`Expected ${count} rows in '${table}', but there are ${actual}.`)
  }

  /** Checks that the table has no rows. */
  async assertDatabaseEmpty(table: TestTable): Promise<void> {
    const actual = await this.countRows(table, {})
    if (actual === 0) return
    throw assertionError(
      `Expected '${table}' to be empty, but it has ${actual} rows.\n\n${await this.someRows(table)}`,
    )
  }

  /** Checks that the model's row is in the database. */
  async assertModelExists(model: ModelWithId): Promise<void> {
    const table = tableName(model.constructor as never)
    if ((await this.countRows(table, { id: model.id })) > 0) return
    throw assertionError(
      `Expected ${model.constructor.name} ${String(model.id)} to exist in '${table}', but it does not.`,
    )
  }

  /** Checks that the model's row is not in the database (it was deleted). */
  async assertModelMissing(model: ModelWithId): Promise<void> {
    const table = tableName(model.constructor as never)
    if ((await this.countRows(table, { id: model.id })) === 0) return
    throw assertionError(
      `Expected ${model.constructor.name} ${String(model.id)} to be gone from '${table}', but it is still there.`,
    )
  }

  /**
   * Runs a seeder in the test's transaction: `database/seeders/DatabaseSeeder` by default, or the
   * one named (`'UserSeeder'`), or a seeder you imported.
   */
  async seed(seeder: string | Seeder = 'DatabaseSeeder'): Promise<void> {
    const code = this.context.facades.boundValue(appCodeToken) as AppCode
    const found = typeof seeder === 'string' ? (await findSeeder(code, seeder)).seeder : seeder
    await runSeeder(found, undefined)
  }

  // ----- Time -----

  /**
   * Moves the app's clock and stops it there (like Laravel's `travel()`): model timestamps,
   * `now()`, cache, session and token expiry all see the new time. `'-1 hour'` goes back.
   */
  travel(duration: Duration): this {
    this.clock().travel(lifetimeSeconds(duration) * 1000)
    return this
  }

  /** Sets the app's clock to `date` and stops it there (like Laravel's `travelTo()`). */
  travelTo(date: Date): this {
    this.clock().travelTo(date)
    return this
  }

  /** Stops the app's clock at the time now: `now()` gives the same time until you travel. */
  freezeTime(): this {
    this.clock().freeze()
    return this
  }

  /** Back to the real time. */
  travelBack(): this {
    this.clock().travelBack()
    return this
  }

  // ----- Errors -----

  /**
   * From now on, reported errors are recorded instead of reported: no report hooks, no `report()`
   * of the error, no log line (like Laravel's `Exceptions::fake()`). Check them with
   * `assertReported()` and `assertNothingReported()`.
   */
  fakeErrors(): this {
    this.errors().fake()
    return this
  }

  /**
   * Checks that an error was reported: of a class (`assertReported(InvalidOrder)`, subclasses
   * too), or one that passes a check (`assertReported((error) => …)`). Needs `fakeErrors()`.
   */
  assertReported(check: ErrorClass | ((error: unknown) => boolean)): this {
    const reported = this.reportedErrors('assertReported')
    const isClass = isErrorClass(check)
    const matches = (error: unknown) =>
      isClass
        ? error instanceof (check as ErrorClass)
        : (check as (error: unknown) => boolean)(error)
    if (reported.some(matches)) return this
    const expected = isClass
      ? `Expected ${(check as ErrorClass).name} to be reported`
      : 'Expected an error that passes the check to be reported'
    if (reported.length === 0) throw assertionError(`${expected}, but nothing was reported.`)
    throw assertionError(
      `${expected}, but ${isClass ? 'it was not' : 'none was'}.\n${listErrors(reported)}`,
    )
  }

  /** Checks that no error of a class (or that passes a check) was reported. Needs `fakeErrors()`. */
  assertNotReported(check: ErrorClass | ((error: unknown) => boolean)): this {
    const reported = this.reportedErrors('assertNotReported')
    const isClass = isErrorClass(check)
    const matches = (error: unknown) =>
      isClass
        ? error instanceof (check as ErrorClass)
        : (check as (error: unknown) => boolean)(error)
    if (!reported.some(matches)) return this
    const expected = isClass
      ? `Expected ${(check as ErrorClass).name} not to be reported, but it was`
      : 'Expected no error that passes the check to be reported, but one was'
    throw assertionError(`${expected}.\n${listErrors(reported)}`)
  }

  /** Checks that no error was reported. Needs `fakeErrors()`. */
  assertNothingReported(): this {
    const reported = this.reportedErrors('assertNothingReported')
    if (reported.length === 0) return this
    const count = reported.length === 1 ? '1 error was' : `${reported.length} errors were`
    throw assertionError(`Expected nothing to be reported, but ${count}.\n${listErrors(reported)}`)
  }

  /** Stops the app and undoes the test's database changes. @internal */
  async close(): Promise<void> {
    await this.running.close()
  }

  private errors(): ErrorHandler {
    return this.context.facades.boundValue(ErrorHandler) as ErrorHandler
  }

  private reportedErrors(method: string): readonly unknown[] {
    const reported = this.errors().fakedErrors()
    if (reported === undefined)
      throw assertionError(`Call app.fakeErrors() before app.${method}().`)
    return reported.map((faked) => faked.error)
  }

  private clock(): Clock {
    return this.context.facades.boundValue(clockToken) as Clock
  }

  private db(): AnyKysely {
    return (this.context.facades.boundValue(DatabaseManager) as DatabaseManager).kysely() as never
  }

  private async countRows(table: string, values: object): Promise<number> {
    const info = await tableInfoByName(table)
    let query = this.db().selectFrom(table).select(sql<number>`count(*)`.as('count'))
    for (const [key, value] of Object.entries(values)) {
      const column = columnOf(info, camelCase(key), `The table '${table}'`)
      query =
        value === null
          ? query.where(column.name, 'is', null)
          : query.where(column.name, '=', writeValue(column, value, info.family, info.timezone))
    }
    const row = await query.executeTakeFirstOrThrow()
    return Number(row.count)
  }

  /** Up to 5 rows of the table, for a failure message. */
  private async someRows(table: string): Promise<string> {
    const info: TableInfo = await tableInfoByName(table)
    const rows = await this.db().selectFrom(table).selectAll().limit(5).execute()
    if (rows.length === 0) return `'${table}' is empty.`
    return [
      `Rows in '${table}' (up to 5):`,
      ...rows.map((row) => `  ${show(rowToAttributes(info, row))}`),
    ].join('\n')
  }
}

/** True for an error class (`InvalidOrder`, `TypeError`), false for a check function. */
function isErrorClass(value: unknown): value is ErrorClass {
  if (typeof value !== 'function' || value.prototype === undefined) return false
  return (
    value === Error ||
    value.prototype instanceof Error ||
    /^class[\s{]/.test(Function.prototype.toString.call(value))
  )
}

/** The errors `fakeErrors()` recorded for a request, as log lines for a failure message. */
function fakedLines(handler: ErrorHandler, requestId: string): LoggedLine[] {
  return (handler.fakedErrors() ?? [])
    .filter((faked) => faked.requestId === requestId)
    .map((faked) => ({
      level: 'error',
      message: `${messageOf(faked.error)} (reported; recorded by app.fakeErrors())`,
      context: { exception: faked.error },
      requestId,
    }))
}

/** `Reported:` and one line per error: `InvalidOrder: Line 2 has no product.` */
function listErrors(errors: readonly unknown[]) {
  return [
    'Reported:',
    ...errors.map((error) => `  ${errorClassName(error)}: ${messageOf(error)}`),
  ].join('\n')
}

function show(values: object) {
  return JSON.stringify(values, (_, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value,
  )
}
