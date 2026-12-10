/** marg/cli: The marg command: new, dev, serve, start, build, make:*, migrate. */
import { build } from './build.js'
import { margVersion } from './marg-package.js'
import { createNewApp } from './new-app.js'
import { serve } from './serve.js'

const help = `Marg ${margVersion()}

Usage:
  marg new <name> [--git] [--no-install]   create a new app in the folder <name>
  marg serve                               run the app (backend only), restart on changes
  marg build                               compile the app to dist/ for production

Options for new:
  --git          create a git repo with a first commit
  --no-install   do not install the packages`

/** Runs the `marg` command with the given arguments. Returns the exit code. */
export async function main(args: readonly string[]): Promise<number> {
  const [command, ...rest] = args
  const flags = rest.filter((arg) => arg.startsWith('--'))
  const values = rest.filter((arg) => !arg.startsWith('--'))

  try {
    switch (command) {
      case 'new': {
        const [name] = values
        const unknown = flags.filter((flag) => !['--git', '--no-install'].includes(flag))
        if (name === undefined || unknown.length > 0) return usageError(unknown)
        createNewApp({
          name,
          parentFolder: process.cwd(),
          git: flags.includes('--git'),
          install: !flags.includes('--no-install'),
        })
        return 0
      }
      case 'serve':
        await serve(process.cwd())
        return 0
      case 'build':
        await build(process.cwd())
        return 0
      case '--version':
      case '-v':
        console.log(margVersion())
        return 0
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        console.log(help)
        return 0
      default:
        return usageError([command])
    }
  } catch (error) {
    console.error(`\n${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

function usageError(unknown: readonly string[]) {
  if (unknown.length > 0) console.error(`Unknown: ${unknown.join(' ')}\n`)
  console.error(help)
  return 1
}
