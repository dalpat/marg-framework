import 'reflect-metadata'
import { existsSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { dirname, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { type INestApplication, Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { ExpressAdapter } from '@nestjs/platform-express'
import type { ControllerClass } from '../http/route.js'
import { isMargApp, type MargApp } from './app.js'
import { type AppCode, findControllers, loadRoutes } from './discovery.js'
import { assertInjectable } from './injection-check.js'
import { applyRoutesToControllers, makeNestController } from './nest-routes.js'

export interface StartOptions {
  /** The port to listen on. Default: `PORT` from `.env`, else 3000. Use 0 for any free port. */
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

  const app = await loadBootstrapFile(file)
  const routes = await loadRoutes(code)
  applyRoutesToControllers(routes)

  const controllers = unique([
    ...routes.map((route) => route.controller),
    ...(await findControllers(code)),
  ])
  assertInjectable(controllers)
  for (const controller of controllers) makeNestController(controller)

  const nest = await NestFactory.create(
    generatedAppModule(app, controllers),
    new ExpressAdapter(),
    {
      abortOnError: false,
      ...(options.logs === false ? { logger: false } : {}),
    },
  )
  await nest.listen(options.port ?? portFromEnv())

  const { port } = nest.getHttpServer().address() as AddressInfo
  return { url: `http://localhost:${port}`, nest, close: () => nest.close() }
}

/** The one Nest module Marg builds for the app. You never write it yourself. */
function generatedAppModule(app: MargApp, controllers: readonly ControllerClass[]) {
  class GeneratedAppModule {}
  Module({ imports: [...(app.options.imports ?? [])], controllers: [...controllers] })(
    GeneratedAppModule,
  )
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

function portFromEnv() {
  const port = Number(process.env.PORT ?? 3000)
  if (!Number.isInteger(port) || port < 0) {
    throw new Error(`PORT in .env must be a number, but it is '${process.env.PORT}'.`)
  }
  return port
}

function unique<Item>(items: readonly Item[]) {
  return [...new Set(items)]
}
