/** marg/core: App start, auto-discovery, config, .env and the facade base. */
import 'reflect-metadata'

export type { AppOptions, MargApp, NestModuleImport } from './app.js'
export { createApp } from './app.js'
export type { RunningApp, StartOptions } from './start-app.js'
export { startApp } from './start-app.js'
