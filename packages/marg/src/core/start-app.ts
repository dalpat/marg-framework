import 'reflect-metadata'
import { existsSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { dirname, extname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  HttpException,
  type INestApplication,
  type INestApplicationContext,
  Module,
  type Provider,
  type Type,
} from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import {
  APP_FILTER,
  APP_GUARD,
  APP_INTERCEPTOR,
  ApplicationConfig,
  HttpAdapterHost,
  NestFactory,
} from '@nestjs/core'
import { ExpressAdapter } from '@nestjs/platform-express'
import { appKeyProblem, keyBytes } from '../auth/app-key.js'
import { Authorizer, authorizerToken } from '../auth/authorizer.js'
import { CsrfExcept } from '../auth/csrf.js'
import {
  AuthenticateRequests,
  type AuthRuntime,
  authRuntimeToken,
  sendPageCookies,
  type UserModelClass,
} from '../auth/request-auth.js'
import { readSessionSettings, Sessions } from '../auth/session.js'
import { OwnSites } from '../auth/stateful.js'
import { RateLimiterManager } from '../cache/rate-limiter.js'
import { CacheManager, type CacheStoreName } from '../cache/repository.js'
import { DatabaseManager } from '../db/manager.js'
import type { ConnectionSettings } from '../db/settings.js'
import { type Middleware, type MiddlewareClass, toMiddlewareUses } from '../http/middleware.js'
import type { ControllerClass } from '../http/route.js'
import { NamedRoutes } from '../http/route-url.js'
import { type Throttle, ThrottleRequests, throttleCounters } from '../http/throttle.js'
import { LogManager } from '../log/logger.js'
import { NestLogger } from '../log/nest-logger.js'
import { tableForClass } from '../orm/naming.js'
import { isMargApp, type MargApp } from './app.js'
import { appCodeToken } from './app-code.js'
import { findAppFolder, loadEnvFile } from './app-folder.js'
import { checkOneNest } from './app-packages.js'
import { Clock, clockToken } from './clock.js'
import { ConfigError, type LoadedConfig, loadConfig, loadedConfigToken } from './config.js'
import { enableCors } from './cors.js'
import {
  type AppCode,
  findControllers,
  findPolicies,
  findUserModel,
  loadRoutes,
} from './discovery.js'
import { MargExceptionFilter, markUnknownRoutes, useErrorHandling } from './error-filter.js'
import { debugOnServerWarning, ErrorHandler } from './errors.js'
import { ExceptionHeadersInterceptor } from './exception-headers.js'
import { type FacadeRoot, startFacadeRoot, stopFacadeRoot } from './facade.js'
import { applyFormRequests } from './form-requests.js'
import { type FrontendMode, serveFrontend } from './frontend.js'
import { type PreparedInjection, prepareInjection } from './injection.js'
import { loadInjectionList } from './injection-list.js'
import { CheckAuthBeforeGuards, RunMiddleware } from './middleware-chain.js'
import {
  acceptPatchToo,
  applyRoutesToControllers,
  checkAllRouteConflicts,
  makeNestController,
  routeMiddleware,
} from './nest-routes.js'
import { trackRequests } from './request-context.js'
import {
  applyRouteBindings,
  bindingProblems,
  boundModelsByName,
  planRouteBindings,
} from './route-bindings.js'
import { TrustedHosts } from './trusted-hosts.js'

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
  const booted = await bootApp(bootstrapFile, { kind: 'http', options }, testing)
  const { nest, facades, appFolder, config, sessions, stop } = booted
  try {
    const app = nest as INestApplication
    // CORS (config/cors.ts) first, so it also answers preflight requests, 404s and errors.
    enableCors(app, config.cors)
    // Behind a load balancer: which proxies' X-Forwarded-* headers count (none by default).
    trustProxies(app, config.app.trustedProxies)
    // Marg's parts can see the request being handled (`paginate()` reads `?page=`).
    app.use(trackRequests)
    // A request no route takes answers 404 "Not Found" (Marg's error filter reads the mark).
    markUnknownRoutes(app)
    // Files in public/ (the built frontend too), and the page for client-side routes. A missing
    // build is only worth a warning outside local development (`marg serve` is backend work).
    // Each page gets the XSRF-TOKEN cookie, so its first POST can send the token.
    serveFrontend(
      app,
      appFolder,
      options.frontend ?? 'build',
      (message) => {
        if (config.app.env !== 'local') booted.logger.write('warning', message, undefined, 'Marg')
      },
      sessions === undefined
        ? undefined
        : (request, response) => sendPageCookies(sessions, request, response),
    )
    // `config` is what `Config` gives: `config.app.port` is `Config.app.port`.
    const port = options.port ?? config.app.port
    await (options.host === undefined ? app.listen(port) : app.listen(port, options.host))

    const address = app.getHttpServer().address() as AddressInfo
    const running: RunningApp = {
      url: `http://localhost:${address.port}`,
      nest: app,
      close: stop,
    }
    return { app: running, facades }
  } catch (error) {
    await stop()
    throw error
  }
}

/** The app, started for a command (`marg posts:prune`): everything but HTTP. @internal */
export interface ConsoleApp {
  /** Nest's container: `nest.get(PostService)`. */
  readonly nest: INestApplicationContext
  readonly facades: FacadeRoot
  /** Runs the error's own `report()` or the report hooks of `createApp({ errors })`. */
  report(error: unknown): Promise<void>
  close(): Promise<void>
}

/**
 * Starts the app for a command, without HTTP: config, `Log`, the database, the cache, policies
 * and Nest's container (so constructor injection works). `inject`: app classes the command asks
 * for; they (and what they need) become providers. Routes and controllers are not loaded.
 * @internal
 */
export async function startConsoleApp(
  bootstrapFile: string,
  inject: readonly Type[] = [],
): Promise<ConsoleApp> {
  const { nest, facades, stop } = await bootApp(
    bootstrapFile,
    { kind: 'console', inject },
    undefined,
  )
  const errors = facades.boundValue(ErrorHandler) as ErrorHandler
  return { nest, facades, report: (error) => errors.reportForCommand(error), close: stop }
}

type BootMode =
  | { readonly kind: 'http'; readonly options: StartOptions }
  | { readonly kind: 'console'; readonly inject: readonly Type[] }

/** Everything `startApp` and `startConsoleApp` share: the app, up to Nest's container. */
async function bootApp(bootstrapFile: string, mode: BootMode, testing: TestingStart | undefined) {
  const file = resolve(bootstrapFile)
  const code: AppCode = { directory: dirname(dirname(file)), extension: extname(file) }
  const appFolder = findAppFolder(code.directory)
  await checkOneNest(appFolder, { HttpException })
  if (testing?.skipEnvFile !== true) loadEnvFile(appFolder)
  const http = mode.kind === 'http' ? mode.options : undefined

  // Config comes first, so `Config` works everywhere in the app, even at the top of a file.
  const config = await loadConfig(code)
  const sessions = prepareSessions(config)
  const facades = startFacadeRoot()
  facades.bind(loadedConfigToken, config)
  facades.bind(appCodeToken, code)
  facades.bind(clockToken, new Clock())
  // The logger is next, so everything after it (Nest's start-up lines too) is logged its way.
  const quiet = http?.logs === false || testing?.quietLogs === true
  // A command's output is its own: without LOG_LEVEL, it logs from `info` up (no SQL lines).
  const level = http === undefined && !process.env.LOG_LEVEL ? 'info' : config.log.level
  const logger = new LogManager(
    { ...config.log, level, ...(quiet ? { channels: [] } : {}) },
    appFolder,
  )
  facades.bind(LogManager, logger)
  const debugWarning = http === undefined ? undefined : debugOnServerWarning(config.app)
  if (debugWarning !== undefined) logger.write('warning', debugWarning, undefined, 'Marg')
  let database: DatabaseManager | undefined
  let cache: CacheManager | undefined

  const stopParts = async () => {
    await cache?.close()
    await database?.close()
    await logger.close()
    stopFacadeRoot(facades)
  }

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
    // Errors: reported and answered the app's way (`createApp({ errors })`), else Laravel's.
    const errors = new ErrorHandler(app.options.errors ?? {}, logger, config.app.debug)
    facades.bind(ErrorHandler, errors)
    const controllers: ControllerClass[] = []
    const routes = http === undefined ? [] : await loadRoutes(code)
    const appMiddleware = app.options.middleware ?? {}
    let patchToo: ReadonlySet<string> = new Set()
    let namedRoutes: NamedRoutes | undefined
    if (http === undefined) {
      // A command can use route() too: the route files are read for their names only. If they
      // fail to load, only route() says so.
      facades.bind(NamedRoutes, await namedRoutesForCommands(code))
    } else {
      // Two routes with one name stop start-up here.
      namedRoutes = new NamedRoutes(routes)
      facades.bind(NamedRoutes, namedRoutes)
      facades.bind(
        TrustedHosts,
        new TrustedHosts(
          config.app.url,
          sessions?.settings.statefulDomains ?? [],
          config.app.trustedHosts,
        ),
      )
      patchToo = applyRoutesToControllers(routes, appMiddleware)
      controllers.push(
        ...unique([...routes.map((route) => route.controller), ...(await findControllers(code))]),
      )
      for (const controller of controllers) makeNestController(controller)
      // The most specific route wins (Nest registers them in that order): two equally specific
      // routes that match the same URLs stop start-up.
      checkAllRouteConflicts(routes, controllers)
    }
    const commandServices = mode.kind === 'console' ? mode.inject : []
    // Middleware: `global` runs for every controller method; the others are on the methods.
    const globalMiddleware =
      http === undefined
        ? []
        : toMiddlewareUses(appMiddleware.global ?? [], 'bootstrap/app.ts: middleware.global')
    const middlewareClasses = unique(
      [...globalMiddleware, ...routes.flatMap((route) => routeMiddleware(route, appMiddleware))]
        .map((use) => use.middleware)
        .filter((middleware): middleware is MiddlewareClass => typeof middleware === 'function'),
    )
    // Rate limits: each Throttle value gets its counter's name (stable across restarts).
    const throttles = throttleCounters([
      ...(['global', 'api', 'web'] as const).map((list) => ({
        place: list,
        entries: appMiddleware[list] ?? [],
      })),
      ...routes.map((route) => ({
        place: `${route.method} ${route.path}`,
        entries: route.middleware,
      })),
    ])

    // What Marg reads from the source (or from the list `marg build` saved): constructor types,
    // request classes, and the policy each model names.
    const list = await loadInjectionList(code)

    // Policies: named in the models' extends lines (`Model<'posts', PostPolicy>`), and found in
    // src/policies. A policy no model names is never used, so Marg says so.
    const { policies, links, unlinked } = await findPolicies(code, list)
    for (const { file, name } of http === undefined ? [] : unlinked) {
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
    // the app classes the controllers and policies need (and the policies). A command's services
    // are registered like policies, and so are middleware classes.
    const injection = await prepareInjection(
      code,
      app.options.imports ?? [],
      controllers,
      [
        ...(policies as readonly Type[]),
        ...commandServices,
        ...(middlewareClasses as readonly Type[]),
      ],
      list,
      routes,
    )
    for (const warning of injection.warnings) logger.write('warning', warning, undefined, 'Marg')
    // `store(request: StorePostRequest)`: the request class comes from the parameter's type.
    await applyFormRequests(controllers, injection)
    // `show(post: Post)` on /posts/:post: route model binding (the models load per request).
    if (http !== undefined) {
      const bindings = await planRouteBindings(routes, injection.methodParameters)
      const problem = bindingProblems(bindings)
      if (problem !== undefined) throw problem
      for (const warning of bindings.warnings) logger.write('warning', warning, undefined, 'Marg')
      applyRouteBindings(bindings)
      namedRoutes?.useBindings(boundModelsByName(bindings))
    }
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
      // `/api` requests from these sites use the session cookie; others are stateless (Sanctum).
      ownSites: new OwnSites(
        config.app.url,
        config.app.port,
        sessions?.settings.statefulDomains ?? [],
      ),
      csrfExcept: new CsrfExcept(app.options.csrf?.except ?? []),
      refusedServerCall: refusedServerCallHint(logger),
    }
    facades.bind(authRuntimeToken, authRuntime)
    const rateLimiter = new RateLimiterManager(cache.store(config.cache.limiter as CacheStoreName))
    facades.bind(RateLimiterManager, rateLimiter)
    const throttleRunners = [...throttles].map(
      ([throttle, counter]) =>
        [throttle, new ThrottleRequests(throttle, counter, rateLimiter) as Middleware] as const,
    )

    const module = generatedAppModule(
      app,
      controllers,
      [
        ...injection.providers,
        databaseProvider(database),
        // Constructor injection works for these too: `constructor(private cache: CacheManager)`.
        { provide: CacheManager, useValue: cache },
        { provide: RateLimiterManager, useValue: rateLimiter },
        { provide: LogManager, useValue: logger },
        ...(http === undefined
          ? []
          : [
              // Every error's answer (one JSON shape, or a page for browsers). Nest tries the app's
              // own filters first: @UseFilters(), then global ones (registered later). Errors are
              // reported before any filter (see useErrorHandling).
              { provide: APP_FILTER, useValue: new MargExceptionFilter() },
              // Sets `request.user` (and checks CSRF) before route guards, pipes and controllers run.
              { provide: APP_GUARD, useValue: new AuthenticateRequests(authRuntime) },
              // Then a route's `auth`/`guest` check, when the route also has Nest guards.
              {
                provide: APP_GUARD,
                useFactory: (config: ApplicationConfig) => new CheckAuthBeforeGuards(config),
                inject: [ApplicationConfig],
              },
              // Headers of HTTP exceptions, like `Retry-After` of a 429 (also when an app's own
              // filter answers it).
              { provide: APP_INTERCEPTOR, useValue: new ExceptionHeadersInterceptor() },
              // Route middleware, inside the one above (so an `abort()` there is handled the same).
              {
                provide: APP_INTERCEPTOR,
                useFactory: (adapter: HttpAdapterHost, ...instances: Middleware[]) =>
                  new RunMiddleware(
                    globalMiddleware,
                    new Map<MiddlewareClass | Throttle, Middleware>([
                      ...middlewareClasses.map(
                        (type, index) => [type, instances[index] as Middleware] as const,
                      ),
                      ...throttleRunners,
                    ]),
                    adapter,
                  ),
                inject: [HttpAdapterHost, ...(middlewareClasses as Type[])],
              },
            ]),
      ],
      config,
    )
    const nest = await withNestHints(async () => {
      if (http === undefined) {
        return NestFactory.createApplicationContext(module, {
          abortOnError: false,
          // A command's output is its own: only Nest's warnings and errors are logged.
          logger: new QuietNestLogger(logger),
        })
      }
      const adapter = expressAdapter(patchToo)
      // Every error is reported once, before any filter answers it.
      useErrorHandling(adapter, errors, logger)
      return NestFactory.create(module, adapter, {
        // The most specific route wins, whatever the order (Laravel Rust and Go).
        routeResolutionStrategy: 'specificity',
        abortOnError: false,
        // Nest's own lines (and `new Logger('X')`) go through Marg's logger: one format.
        logger: http.logs === false ? false : new NestLogger(logger),
      })
    })
    facades.useContainer(nest)
    authorizer.useContainer(nest)

    const stop = async () => {
      try {
        await nest.close()
      } finally {
        await stopParts()
      }
    }
    return { nest, facades, appFolder, config, logger, sessions, stop }
  } catch (error) {
    await stopParts()
    throw error
  }
}

/**
 * Express's `trust proxy`, from `TRUSTED_PROXIES` (Laravel's TrustProxies): the client's IP
 * (`request.ip()`), the scheme and the host come from `X-Forwarded-For`, `-Proto` and `-Host`
 * only when the request comes through one of these proxies. Nothing is trusted by default, so a
 * client can't pick its own IP (and dodge the login limit) by sending the header itself. `*` (or
 * `**`) trusts the proxy that connects to the app, like Laravel's.
 */
function trustProxies(app: INestApplication, proxies: readonly string[]) {
  const list = proxies.map((proxy) => proxy.trim()).filter((proxy) => proxy !== '')
  const setting =
    list.length === 0 ? false : list.some((proxy) => proxy === '*' || proxy === '**') ? 1 : list
  const express = app.getHttpAdapter().getInstance() as { set(name: string, value: unknown): void }
  try {
    express.set('trust proxy', setting)
  } catch (error) {
    throw new ConfigError([
      `app.trustedProxies (TRUSTED_PROXIES) is ${JSON.stringify(list.join(', '))}: ${(error as Error).message}. ` +
        'Use IP addresses or ranges (10.0.0.0/8), loopback, linklocal, uniquelocal, or * for the proxy in front of the app',
    ])
  }
}

/** Nest's logger for commands: Nest's start-up lines are left out, its warnings and errors kept. */
class QuietNestLogger extends NestLogger {
  override log() {}
  override debug() {}
  override verbose() {}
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
  const settings = readConnectionSettings(database, appFolder, config.app.timezone)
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

/**
 * A hint in the log when the CSRF check refuses what looks like a call from a server (a
 * webhook): once per route, so a busy caller does not fill the log. The answer stays the same.
 */
function refusedServerCallHint(logger: LogManager) {
  const told = new Set<string>()
  return (method: string, route: string) => {
    const key = `${method} ${route}`
    if (told.has(key) || told.size >= 100) return
    told.add(key)
    const example = route.replace(/^\/+/, '').replace(/:[^/]+/g, '*') || 'webhooks/*'
    logger.write(
      'warning',
      `${key} got 403 "CSRF token mismatch": the request had no Origin, Referer, ` +
        'Sec-Fetch-Site or cookies, so it looks like a call from a server (a webhook). Calls ' +
        'from servers belong in routes/api.ts, or add the path to csrf.except in bootstrap/app.ts: ' +
        `createApp({ csrf: { except: ['${example}'] } }).`,
      undefined,
      'Marg',
    )
  }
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

/** Imports `bootstrap/app` and checks it exports `createApp()`. @internal */
export async function loadBootstrapFile(file: string) {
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

/**
 * Nest's start-up errors, with Marg's hint where Nest's is unclear: "can't resolve dependencies
 * of the X (?) … argument Function at index [0]" is a constructor type that is gone at run time,
 * almost always one imported with `import type` (Biome's autofix, an editor's auto-import).
 * Marg's own classes don't mind (Marg reads their types from the source); plain Nest providers in
 * `createApp({ imports })` do.
 */
async function withNestHints<T>(start: () => Promise<T>): Promise<T> {
  try {
    return await start()
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const owner = /can't resolve dependencies of the (\S+)/.exec(message)?.[1]
    const erased = /argument (?:Function|Object) at index \[(\d+)\]/.exec(message)
    if (owner === undefined || erased === null) throw error
    throw new Error(
      `${message}\n\nMarg: ${owner}: a constructor parameter type imported with \`import type\` ` +
        `is erased; import it as a value (parameter ${Number(erased[1]) + 1}), like ` +
        "`import { HttpAdapterHost } from '@nestjs/core'`, not `import type`.",
      { cause: error },
    )
  }
}

/** Nest's Express adapter; a resource's update() also takes PATCH on its PUT paths. */
function expressAdapter(patchToo: ReadonlySet<string>) {
  const adapter = new ExpressAdapter()
  acceptPatchToo(adapter, patchToo)
  return adapter
}

/** The named routes, for `route()` in a command; or why the route files could not be read. */
async function namedRoutesForCommands(code: AppCode): Promise<NamedRoutes | Error> {
  try {
    return new NamedRoutes(await loadRoutes(code))
  } catch (error) {
    return new Error(
      `route() needs the route files, but they could not be read: ${(error as Error).message}`,
    )
  }
}
