/** `marg key:generate`: sets `APP_KEY` in `.env`, like Laravel's `php artisan key:generate`. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { generateAppKey } from '../auth/app-key.js'

export interface KeyGenerateOptions {
  readonly appFolder: string
  /** `--show`: print a new key, change nothing. */
  readonly show?: boolean
  /** `--force`: also in production (it logs every user out). */
  readonly force?: boolean
  readonly log?: (line: string) => void
}

/** Sets a new `APP_KEY` in `.env`. Returns the exit code. */
export function keyGenerate(options: KeyGenerateOptions): number {
  const log = options.log ?? console.log
  const key = generateAppKey()
  if (options.show === true) {
    log(key)
    return 0
  }
  const envFile = join(options.appFolder, '.env')
  if (!existsSync(envFile)) {
    throw new Error('There is no .env file here. Copy .env.example to .env, then run this again.')
  }
  const text = readFileSync(envFile, 'utf8')
  const appEnv = process.env.APP_ENV || /^APP_ENV=(.*)$/m.exec(text)?.[1]?.trim()
  if (appEnv === 'production' && options.force !== true) {
    log(
      'The app runs in production (APP_ENV=production). A new APP_KEY logs every user out. ' +
        'Add --force to do it anyway.',
    )
    return 1
  }
  writeFileSync(envFile, withEnvValue(text, 'APP_KEY', key))
  log('Application key set successfully.')
  return 0
}

/** The `.env` text with `NAME=value` set: the line is replaced, or added after `APP_NAME`. */
export function withEnvValue(text: string, name: string, value: string): string {
  const line = new RegExp(`^${name}=.*$`, 'm')
  if (line.test(text)) return text.replace(line, () => `${name}=${value}`)
  const appName = /^APP_NAME=.*$/m.exec(text)
  if (appName === null) return `${name}=${value}\n${text}`
  const end = appName.index + appName[0].length
  return `${text.slice(0, end)}\n${name}=${value}${text.slice(end)}`
}
