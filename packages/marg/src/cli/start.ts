import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { TwoNestCopiesError } from '../core/app-packages.js'
import { ConfigError } from '../core/config.js'
import { type StartOptions, startApp } from '../core/index.js'
import { InjectionError } from '../core/injection.js'
import { DatabaseError } from '../db/errors.js'
import { outputFolder } from './serve.js'

/**
 * Starts the app in this process and says where it runs. Returns `undefined` (and sets the exit
 * code) when it cannot start. `shownUrl`: the URL to print, when it is not the app's own
 * (`marg dev` puts the app behind its own URL).
 */
export async function runApp(bootstrapFile: string, options: StartOptions = {}, shownUrl?: string) {
  try {
    const app = await startApp(bootstrapFile, options)
    // On Ctrl+C or a restart, let Nest close the app cleanly.
    app.nest.enableShutdownHooks()
    console.log(`\nThe app runs at ${shownUrl ?? app.url}`)
    return app
  } catch (error) {
    // A config, injection or database problem is the user's to fix, not a bug: show the message,
    // without a stack trace.
    const usersToFix =
      error instanceof ConfigError ||
      error instanceof InjectionError ||
      error instanceof DatabaseError ||
      error instanceof TwoNestCopiesError
    console.error(usersToFix ? `\n${error.message}` : error)
    process.exitCode = 1
    return undefined
  }
}

/** `marg start`: runs the built app (`dist/`, from `marg build`) for production. */
export async function startBuiltApp(appFolder: string) {
  const bootstrapFile = join(appFolder, outputFolder, 'bootstrap', 'app.js')
  if (!existsSync(bootstrapFile)) {
    throw new Error(
      `There is no built app (${outputFolder}/bootstrap/app.js). Run \`marg build\` first.`,
    )
  }
  // Stack traces point to the TypeScript source.
  process.setSourceMapsEnabled(true)
  const app = await runApp(bootstrapFile)
  return app === undefined ? 1 : 0
}
