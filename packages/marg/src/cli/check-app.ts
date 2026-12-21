/**
 * `node check-app.js <app>/dist`: `marg build` runs this to check the built app's parameters (see
 * `checkAppParameters`). It is a process of its own because it loads the app's code, which may
 * leave something open (a connection, a timer). Exit code 3: the app would not start.
 */
// First, before anything that imports Nest (so the rest is loaded below): a linked Marg uses the
// app's packages.
import '../core/app-packages.js'

const directory = process.argv[2]
if (directory === undefined) throw new Error('Usage: node check-app.js <path to dist> [--quiet]')
// --quiet: only the errors that stop the app (`marg build` checks again after its compile).
const quiet = process.argv.includes('--quiet')

const { checkAppParameters } = await import('../core/check-app.js')
const { InjectionError } = await import('../core/injection.js')
const { RouteError } = await import('../core/nest-routes.js')
let exitCode = 0
try {
  for (const warning of await checkAppParameters({ directory, extension: '.js' })) {
    if (!quiet) console.error(`Warning: ${warning}`)
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof InjectionError || error instanceof RouteError) {
    console.error(`\n${message}`)
    exitCode = 3
  } else if (!quiet) {
    // For example a config value that only the production server has. Start-up checks it all again.
    console.error(`Warning: Marg could not check the parameters of your controllers: ${message}`)
  }
}
process.exit(exitCode)
