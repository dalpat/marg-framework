/**
 * `node serve-route-types.js`: `marg serve` runs this in the app folder after each compile, to
 * keep `routes/types.ts` up to date. It reads the routes from the code `marg serve` just compiled
 * (`dist/`), in a process of its own so they are read fresh. Exit code 10: the file changed (the
 * compiler then runs again, and `marg serve` restarts the app after that compile only).
 */
// First, before anything that imports Nest: a linked Marg uses the app's packages.
import '../core/app-packages.js'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const appFolder = process.cwd()
const file = join(appFolder, 'routes', 'types.ts')
const read = () => (existsSync(file) ? readFileSync(file, 'utf8') : undefined)
const { routeTypes } = await import('./route-types.js')
const { outputFolder } = await import('./serve.js')
try {
  const before = read()
  const code = { directory: join(appFolder, outputFolder), extension: '.js' }
  const status = await routeTypes({ appFolder, quiet: true, code })
  process.exit(status === 0 && read() !== before ? 10 : status)
} catch (error) {
  console.error(`marg route:types: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
