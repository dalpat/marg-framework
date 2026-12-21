/** marg/core: App start, auto-discovery, config, .env and the facade base. */
// First, before anything that imports Nest: a linked Marg uses the app's packages.
import './app-packages.js'
import 'reflect-metadata'

export type { CheckedCsrfExcept, CsrfExceptError, CsrfOptions } from '../auth/csrf.js'
export type { AppMiddleware, AppOptions, MargApp, NestModuleImport } from './app.js'
export { createApp } from './app.js'
export { now } from './clock.js'
export type {
  ConfigFile,
  ConfigFiles,
  ConfigFilesIn,
  FrameworkConfig,
  LoadedConfig,
  ReadonlyDeep,
} from './config.js'
export { Config, defineConfig } from './config.js'
export type { Env } from './env.js'
export { MargExceptionFilter } from './error-filter.js'
export type {
  ErrorClass,
  ErrorContext,
  ErrorOf,
  ErrorOptions,
  RenderEntries,
  RenderResult,
  ReportEntries,
} from './errors.js'
export type { FrontendMode } from './frontend.js'
export type { RunningApp, StartOptions } from './start-app.js'
export { startApp } from './start-app.js'
