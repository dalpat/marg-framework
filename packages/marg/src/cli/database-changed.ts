import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * Tells a running `marg serve` that migrations changed the database, so it runs `db:types`: a
 * small file in `node_modules/.cache/marg/`, which `marg serve` watches. It works from any
 * terminal, and costs nothing when `marg serve` is not running.
 */
export function databaseChanged(appFolder: string) {
  if (!existsSync(join(appFolder, 'node_modules'))) return
  const file = databaseChangedFile(appFolder)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${new Date().toISOString()}\n`)
}

/** The file `marg serve` watches to know that migrations ran. */
export function databaseChangedFile(appFolder: string) {
  return join(appFolder, 'node_modules', '.cache', 'marg', 'database-changed')
}
