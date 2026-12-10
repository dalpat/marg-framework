import 'reflect-metadata'
import { existsSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { dirname, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { type INestApplication, Module, type Provider } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { NestFactory } from '@nestjs/core'
import { ExpressAdapter } from '@nestjs/platform-express'
import type { ControllerClass } from '../http/route.js'
import { isMargApp, type MargApp } from './app.js'
import { type LoadedConfig, loadConfig, loadedConfigToken } from './config.js'
import { type AppCode, findControllers, loadRoutes } from './discovery.js'
import { startFacadeRoot, stopFacadeRoot } from './facade.js'
import { prepareInjection } from './injection.js'
import { applyRoutesToControllers, makeNestController } from './nest-routes.js'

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
  loadEnvFile(code.directory)

  // Config comes first, so `Config` works everywhere in the app, even at the top of a file.
  const config = await loadConfig(code)
  const facades = startFacadeRoot()
  facades.bind(loadedConfigToken, config)

  try {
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
      generatedAppModule(app, controllers, providers, config),
      new ExpressAdapter(),
      {
        abortOnError: false,
        ...(options.logs === false ? { logger: false } : {}),
      },
    )
    facades.useContainer(nest)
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
          stopFacadeRoot(facades)
        }
      },
    }
  } catch (error) {
    stopFacadeRoot(facades)
    throw error
  }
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

/** Loads `.env` from the app folder (the nearest folder with a package.json). Real env vars win. */
function loadEnvFile(codeDirectory: string) {
  for (let folder = codeDirectory; ; folder = dirname(folder)) {
    if (existsSync(join(folder, 'package.json'))) {
      const envFile = join(folder, '.env')
      if (existsSync(envFile)) process.loadEnvFile(envFile)
      return
    }
    if (dirname(folder) === folder) return
  }
}

function unique<Item>(items: readonly Item[]) {
  return [...new Set(items)]
}
