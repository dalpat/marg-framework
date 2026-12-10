/**
 * Runs one app process for `marg serve`: `node run-app.js <app>/dist/bootstrap/app.js`.
 * `marg serve` starts it again after each compile.
 */
import { ConfigError } from '../core/config.js'
import { startApp } from '../core/index.js'
import { InjectionError } from '../core/injection.js'
import { DatabaseError } from '../db/errors.js'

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
  // A config, injection or database problem is the user's to fix, not a bug: show the message,
  // without a stack trace.
  const usersToFix =
    error instanceof ConfigError ||
    error instanceof InjectionError ||
    error instanceof DatabaseError
  console.error(usersToFix ? `\n${error.message}` : error)
  process.exitCode = 1
}
