/**
 * Runs one app process for `marg serve`: `node run-app.js <app>/dist/bootstrap/app.js`.
 * `marg serve` starts it again after each compile.
 */
import { ConfigError } from '../core/config.js'
import { startApp } from '../core/index.js'

const bootstrapFile = process.argv[2]
if (bootstrapFile === undefined) {
  throw new Error('Usage: node run-app.js <path to dist/bootstrap/app.js>')
}

try {
  const app = await startApp(bootstrapFile)
  // On Ctrl+C or a restart, let Nest close the app cleanly.
  app.nest.enableShutdownHooks()
  console.log(`\nThe app runs at ${app.url}`)
} catch (error) {
  // A config problem is the user's to fix, not a bug: show the list, without a stack trace.
  console.error(error instanceof ConfigError ? `\n${error.message}` : error)
  process.exitCode = 1
}
