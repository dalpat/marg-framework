#!/usr/bin/env node
/**
 * The `marg` command. Inside an app, a globally installed `marg` hands over to the app's own
 * `marg` (in its node_modules), so each app keeps its own version.
 */
// First, before anything that imports Nest: a linked Marg uses the app's packages.
import '../core/app-packages.js'
import { pathToFileURL } from 'node:url'
import { findAppMargCommand } from './hand-over.js'

const appMargCommand = findAppMargCommand(process.cwd())

if (appMargCommand === undefined) {
  const { main } = await import('./index.js')
  process.exitCode = await main(process.argv.slice(2))
} else {
  await import(pathToFileURL(appMargCommand).href)
}
