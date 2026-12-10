import 'reflect-metadata'
import { existsSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { dirname, extname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { type INestApplication, Module, type Provider, type Type } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { APP_GUARD, APP_INTERCEPTOR, NestFactory } from '@nestjs/core'
import { ExpressAdapter } from '@nestjs/platform-express'
import { appKeyProblem, keyBytes } from '../auth/app-key.js'
import { Authorizer, authorizerToken } from '../auth/authorizer.js'
import {
  AuthenticateRequests,
  type AuthRuntime,
  authRuntimeToken,
  type UserModelClass,
} from '../auth/request-auth.js'
import { readSessionSettings, Sessions } from '../auth/session.js'
import { RateLimiterManager } from '../cache/rate-limiter.js'
import { CacheManager, type CacheStoreName } from '../cache/repository.js'
import { DatabaseManager } from '../db/manager.js'
import type { ConnectionSettings } from '../db/settings.js'
import type { ControllerClass } from '../http/route.js'
import { LogManager } from '../log/logger.js'
import { NestLogger } from '../log/nest-logger.js'
import { LogServerErrorsInterceptor } from '../log/server-errors.js'
import { tableForClass } from '../orm/naming.js'
import { isMargApp, type MargApp } from './app.js'
import { appCodeToken } from './app-code.js'
import { findAppFolder, loadEnvFile } from './app-folder.js'
import { Clock, clockToken } from './clock.js'
import { ConfigError, type LoadedConfig, loadConfig, loadedConfigToken } from './config.js'
import {
  type AppCode,
  findControllers,
  findPolicies,
  findUserModel,
  loadRoutes,
} from './discovery.js'
import { ExceptionHeadersInterceptor } from './exception-headers.js'
import { type FacadeRoot, startFacadeRoot, stopFacadeRoot } from './facade.js'
import { applyFormRequests } from './form-requests.js'
import { type FrontendMode, serveFrontend } from './frontend.js'
import { type PreparedInjection, prepareInjection } from './injection.js'
import { loadInjectionList } from './injection-list.js'
import { applyRoutesToControllers, makeNestController } from './nest-routes.js'
import { trackRequests } from './request-context.js'

export interface StartOptions {
  /** The port to listen on. Default: `Config.app.port` (`PORT` in `.env`, else 3000). Use 0 for any free port. */
  readonly port?: number
  /** The address to listen on. Default: every address (Nest's default). */
  readonly host?: string
  /** Write log lines (`Log`, and Nest's own). Default: true. `false` keeps the app quiet (tests). */
  readonly logs?: boolean
  /**
   * Page requests no route takes: `build` (default) answers with `public/build/index.html`;
   * `vite` is for `marg dev`, which answers them with Vite's page.
   */
  readonly frontend?: FrontendMode
}

export interface RunningApp {
  /** For example `http://localhost:3000`. */
  readonly url: string
  /** The Nest application underneath, for anything Marg does not cover. */
  readonly nest: INestApplication
  /** Stops the server. */
  close(): Promise<void>
}

/** What `marg/testing` changes when it starts an app for a test. @internal */
export interface TestingStart {
  /** Do not load `.env`: the test loaded `.env.testing` instead. */
  readonly skipEnvFile: boolean
  /** Write no log lines (the test still sees them through `LogManager.listen()`). */
  readonly quietLogs: boolean
  /** The database the test uses instead of the app's own (a copy, or SQLite in memory). */
  database(
    settings: ConnectionSettings,
  ): Promise<{ readonly settings: ConnectionSettings; readonly sqliteImage?: Buffer }>
}

/**
 * Starts the app whose `bootstrap/app` file is given. `marg serve` calls this; tests can too.
 *
 * The bootstrap file decides where the code is: `dist/bootstrap/app.js` means the compiled code
 * in `dist/`, `bootstrap/app.ts` means the TypeScript source (when Vitest runs it).
 */
export async function startApp(
  bootstrapFile: string,
  options: StartOptions = {},
): Promise<RunningApp> {
  return (await startAppWith(bootstrapFile, options, undefined)).app
}

/** `startApp`, plus what `marg/testing` needs: its changes, and the app's facades. @internal */
export async function startAppWith(
  bootstrapFile: string,
  options: StartOptions,
  testing: TestingStart | undefined,
): Promise<{ app: RunningApp; facades: FacadeRoot }> {
  const file = resolve(bootstrapFile)
  const code: AppCode = { directory: dirname(dirname(file)), extension: extname(file) }
  const appFolder = findAppFolder(code.directory)
  if (testing?.skipEnvFile !== true) loadEnvFile(appFolder)

  // Config comes first, so `Config` works everywhere in the app, even at the top of a file.
  const config = await loadConfig(code)
  const sessions = prepareSessions(config)
  const facades = startFacadeRoot()
  facades.bind(loadedConfigToken, config)
  facades.bind(appCodeToken, code)
  facades.bind(clockToken, new Clock())
  // The logger is next, so everything after it (Nest's start-up lines too) is logged its way.
  const quiet = options.logs === false || testing?.quietLogs === true
  const logger = new LogManager(quiet ? { ...config.log, channels: [] } : config.log, appFolder)
  facades.bind(LogManager, logger)
  let database: DatabaseManager | undefined
  let cache: CacheManager | undefined

  try {
    // Then the database: a wrong `.env` (or a server that is not running) stops start-up now,
    // with a clear message, instead of failing on the first request.
    database = await connectDatabase(config, appFolder, logger, testing)
    facades.bind(DatabaseManager, database)
    // The cache: a Redis store connects now, so a wrong `.env` stops start-up too.
    cache = new CacheManager(config.cache, database, appFolder)
    facades.bind(CacheManager, cache)
    await cache.connect([config.cache.default, config.cache.limiter])

    const app = await loadBootstrapFile(file)
    const routes = await loadRoutes(code)
    applyRoutesToControllers(routes)

    const controllers = unique([
      ...routes.map((route) => route.controller),
      ...(await findControllers(code)),
    ])
    for (const controller of controllers) makeNestController(controller)

    // What Marg reads from the source (or from the list `marg build` saved): constructor types,
    // request classes, and the policy each model names.
    const list = await loadInjectionList(code)

    // Policies: named in the models' extends lines (`Model<'posts', PostPolicy>`), and found in
    // src/policies. A policy no model names is never used, so Marg says so.
    const { policies, links, unlinked } = await findPolicies(code, list)
    for (const { file, name } of unlinked) {
      const model = modelNameFor(name)
      logger.write(
        'warning',
        `${file}: no model names ${name}, so it is never used. Name it in the extends line of ` +
          `the model it is for: \`class ${model} extends Model<'${tableForClass(model)}', ${name}>\`.`,
        undefined,
        'Marg',
      )
    }

    // Plain classes need no @Injectable(): Marg tells Nest their constructor types, and registers
    // the app classes the controllers and policies need (and the policies).
    const injection = await prepareInjection(
      code,
      app.options.imports ?? [],
      controllers,
      policies as readonly Type[],
      list,
    )
    // `store(request: StorePostRequest)`: the request class comes from the parameter's type.
    await applyFormRequests(controllers, injection)
    const authorizer = new Authorizer(
      app.options.authorization,
      await guestMethods(policies as readonly Type[], injection),
      links,
    )
    facades.bind(authorizerToken, authorizer)

    // Login: who makes each request (a Bearer token, the session cookie, the app's own hook).
    const authRuntime: AuthRuntime = {
      sessions,
      userModel: (app.options.auth?.model ?? (await findUserModel(code))) as
        | UserModelClass
        | undefined,
      findUser: app.options.auth?.user,
    }
    facades.bind(authRuntimeToken, authRuntime)
    const rateLimiter = new RateLimiterManager(cache.store(config.cache.limiter as CacheStoreName))
    facades.bind(RateLimiterManager, rateLimiter)

    const nest = await NestFactory.create(
      generatedAppModule(
        app,
        controllers,
        [
          ...injection.providers,
          databaseProvider(database),
          // Constructor injection works for these too: `constructor(private cache: CacheManager)`.
          { provide: CacheManager, useValue: cache },
          { provide: RateLimiterManager, useValue: rateLimiter },
          { provide: LogManager, useValue: logger },
          // Sets `request.user` (and checks CSRF) before route guards, pipes and controllers run.
          { provide: APP_GUARD, useValue: new AuthenticateRequests(authRuntime) },
          // Headers of HTTP exceptions, like `Retry-After` of a 429.
          { provide: APP_INTERCEPTOR, useValue: new ExceptionHeadersInterceptor() },
          // 5xx HTTP exceptions are logged (Nest logs other errors itself, through Marg's logger).
          { provide: APP_INTERCEPTOR, useValue: new LogServerErrorsInterceptor(logger) },
        ],
        config,
      ),
      new ExpressAdapter(),
      {
        abortOnError: false,
        // Nest's own lines (and `new Logger('X')`) go through Marg's logger: one format.
        logger: options.logs === false ? false : new NestLogger(logger),
      },
    )
    facades.useContainer(nest)
    authorizer.useContainer(nest)
    // Marg's parts can see the request being handled (`paginate()` reads `?page=`).
    nest.use(trackRequests)
    // Files in public/ (the built frontend too), and the page for client-side routes. A missing
    // build is only worth a warning outside local development (`marg serve` is backend work).
    serveFrontend(nest, appFolder, options.frontend ?? 'build', (message) => {
      if (config.app.env !== 'local') logger.write('warning', message, undefined, 'Marg')
    })
    // `config` is what `Config` gives: `config.app.port` is `Config.app.port`.
    const port = options.port ?? config.app.port
    await (options.host === undefined ? nest.listen(port) : nest.listen(port, options.host))

    const address = nest.getHttpServer().address() as AddressInfo
    const running: RunningApp = {
      url: `http://localhost:${address.port}`,
      nest,
      close: async () => {
        try {
          await nest.close()
        } finally {
          await cache?.close()
          await database?.close()
          await logger.close()
          stopFacadeRoot(facades)
        }
      },
    }
    return { app: running, facades }
  } catch (error) {
    await cache?.close()
    await database?.close()
    await logger.close()
    stopFacadeRoot(facades)
    throw error
  }
}

/**
 * Connects to the database of `config/database.ts`, if the app has one. Without it, `DB` gives a
 * clear error when it is used.
 */
async function connectDatabase(
  config: LoadedConfig,
  appFolder: string,
  logger: LogManager,
  testing: TestingStart | undefined,
) {
  const database = (config as { database?: unknown }).database
  if (database === undefined) return new DatabaseManager(undefined)
  const { readConnectionSettings } = await import('../db/settings.js')
  const settings = readConnectionSettings(database, appFolder)
  const test = testing === undefined ? undefined : await testing.database(settings)
  // Each query is a `debug` line (SQL with `?` for values, never the values: they may be secret).
  const onQuery = logger.isEnabled('debug')
    ? (query: string, milliseconds: number) =>
        logger.write('debug', query, { ms: Math.round(milliseconds * 100) / 100 }, 'DB')
    : undefined
  return DatabaseManager.connect(test?.settings ?? settings, appFolder, {
    ...(onQuery === undefined ? {} : { onQuery }),
    ...(test?.sqliteImage === undefined ? {} : { sqliteImage: test.sqliteImage }),
  })
}

/**
 * The sessions, when the app has `config/session.ts`. Sessions sign their cookies with `APP_KEY`,
 * so a missing key stops start-up with a clear message.
 */
function prepareSessions(config: LoadedConfig): Sessions | undefined {
  const raw = (config as { session?: unknown }).session
  if (raw === undefined) return undefined
  const problems: string[] = []
  const settings = readSessionSettings(raw, problems)
  const keyProblem = appKeyProblem(config.app.key)
  if (keyProblem !== undefined) problems.push(keyProblem)
  if (settings.driver === 'database' && (config as { database?: unknown }).database === undefined) {
    problems.push(
      "session.driver is 'database' (SESSION_DRIVER), but the app has no config/database.ts. " +
        'Add it, or use SESSION_DRIVER=memory.',
    )
  }
  if (problems.length > 0) throw new ConfigError(problems)
  return new Sessions(settings, keyBytes(config.app.key as string))
}

/** The database connection is a Nest provider too, so constructor injection works. */
function databaseProvider(database: DatabaseManager | undefined): Provider {
  return { provide: DatabaseManager, useValue: database }
}

/** The one Nest module Marg builds for the app. You never write it yourself. */
function generatedAppModule(
  app: MargApp,
  controllers: readonly ControllerClass[],
  providers: readonly Provider[],
  config: LoadedConfig,
) {
  class GeneratedAppModule {}
  Module({
    imports: [
      // Nest's own config system gets the same values, so `configService.get('app.name')` works.
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => config] }),
      ...(app.options.imports ?? []),
    ],
    controllers: [...controllers],
    providers: [...providers],
  })(GeneratedAppModule)
  return GeneratedAppModule
}

async function loadBootstrapFile(file: string) {
  if (!existsSync(file)) {
    throw new Error(`Marg cannot find ${file}. Is the app compiled?`)
  }
  const { default: app }: { default?: unknown } = await import(pathToFileURL(file).href)
  if (!isMargApp(app)) {
    throw new Error(`${file} must end with \`export default createApp()\` (from 'marg/core').`)
  }
  return app
}

/**
 * The policy methods (and `before`) whose user parameter may be missing (`user: User | null`):
 * guests are let into those, like Laravel's optional type-hint. Other methods deny guests.
 */
async function guestMethods(
  policies: readonly Type[],
  injection: Pick<PreparedInjection, 'methodParameters'>,
) {
  const byPolicy = new Map<unknown, Set<string>>()
  for (const policy of policies) {
    const names = new Set<string>()
    for (const name of Object.getOwnPropertyNames(policy.prototype)) {
      if (name === 'constructor') continue
      const parameters = await injection.methodParameters(policy, name)
      if (parameters?.[0]?.optional) names.add(name)
    }
    if (names.size > 0) byPolicy.set(policy, names)
  }
  return byPolicy
}

/** The model a policy is for, by its name: `PostPolicy` is for `Post`. */
function modelNameFor(policyName: string) {
  return policyName.endsWith('Policy') && policyName !== 'Policy'
    ? policyName.slice(0, -'Policy'.length)
    : 'Post'
}

function unique<Item>(items: readonly Item[]) {
  return [...new Set(items)]
}
