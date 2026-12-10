import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** The app folder: the nearest folder (going up) with a package.json. */
export function findAppFolder(codeDirectory: string) {
  for (let folder = codeDirectory; ; folder = dirname(folder)) {
    if (existsSync(join(folder, 'package.json'))) return folder
    if (dirname(folder) === folder) return codeDirectory
  }
}

/** Loads `.env` from the app folder. Real environment variables win over it. */
export function loadEnvFile(appFolder: string) {
  const envFile = join(appFolder, '.env')
  if (existsSync(envFile)) process.loadEnvFile(envFile)
}
