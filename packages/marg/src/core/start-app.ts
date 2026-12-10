import 'reflect-metadata'
import { existsSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { dirname, extname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { type INestApplication, Module, type Provider } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { NestFactory } from '@nestjs/core'
import { ExpressAdapter } from '@nestjs/platform-express'
import { DatabaseManager } from '../db/manager.js'
import type { ControllerClass } from '../http/route.js'
import { isMargApp, type MargApp } from './app.js'
import { appCodeToken } from './app-code.js'
import { findAppFolder, loadEnvFile } from './app-folder.js'
import { type LoadedConfig, loadConfig, loadedConfigToken } from './config.js'
import { type AppCode, findControllers, loadRoutes } from './discovery.js'
import { startFacadeRoot, stopFacadeRoot } from './facade.js'
import { prepareInjection } from './injection.js'
import { applyRoutesToControllers, makeNestController } from './nest-routes.js'
import { trackRequests } from './request-context.js'

export interface StartOptions {
  /** The port to listen on. Default: `Config.app.port` (`PORT` in `.env`, else 3000). Use 0 for any free port. */
  readonly port?: number
  /** Show Nest's start-up logs. Default: true. */
  readonly logs?: boolean
}

export interface RunningApp {
  /** For example `http://localhost:3000`. */
  readonly url: string
  /** The Nest application underneath, for anything Marg does not cover. */
  readonly nest: INestApplication
  /** Stops the server. */
  close(): Promise<void>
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
  const file = resolve(bootstrapFile)
  const code: AppCode = { directory: dirname(dirname(file)), extension: extname(file) }
  const appFolder = findAppFolder(code.directory)
  loadEnvFile(appFolder)

  // Config comes first, so `Config` works everywhere in the app, even at the top of a file.
  const config = await loadConfig(code)
  const facades = startFacadeRoot()
  facades.bind(loadedConfigToken, config)
  facades.bind(appCodeToken, code)
  let database: DatabaseManager | undefined

  try {
    // Then the database: a wrong `.env` (or a server that is not running) stops start-up now,
    // with a clear message, instead of failing on the first request.
    database = await connectDatabase(config, appFolder)
    facades.bind(DatabaseManager, database)

    const app = await loadBootstrapFile(file)
    const routes = await loadRoutes(code)
    applyRoutesToControllers(routes)

    const controllers = unique([
      ...routes.map((route) => route.controller),
      ...(await findControllers(code)),
    ])
    for (const controller of controllers) makeNestController(controller)
    // Plain classes need no @Injectable(): Marg tells Nest their constructor types, and registers
    // the app classes the controllers need.
    const providers = await prepareInjection(code, app.options.imports ?? [], controllers)

    const nest = await NestFactory.create(
      generatedAppModule(app, controllers, [...providers, databaseProvider(database)], config),
      new ExpressAdapter(),
      {
        abortOnError: false,
        ...(options.logs === false ? { logger: false } : {}),
      },
    )
    facades.useContainer(nest)
    // Marg's parts can see the request being handled (`paginate()` reads `?page=`).
    nest.use(trackRequests)
    // `config` is what `Config` gives: `config.app.port` is `Config.app.port`.
    await nest.listen(options.port ?? config.app.port)

    const { port } = nest.getHttpServer().address() as AddressInfo
    return {
      url: `http://localhost:${port}`,
      nest,
      close: async () => {
        try {
          await nest.close()
        } finally {
          await database?.close()
          stopFacadeRoot(facades)
        }
      },
    }
  } catch (error) {
    await database?.close()
    stopFacadeRoot(facades)
    throw error
  }
}

/**
 * Connects to the database of `config/database.ts`, if the app has one. Without it, `DB` gives a
 * clear error when it is used.
 */
async function connectDatabase(config: LoadedConfig, appFolder: string) {
  const database = (config as { database?: unknown }).database
  if (database === undefined) return new DatabaseManager(undefined)
  const { readConnectionSettings } = await import('../db/settings.js')
  return DatabaseManager.connect(readConnectionSettings(database, appFolder), appFolder)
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

function unique<Item>(items: readonly Item[]) {
  return [...new Set(items)]
}
