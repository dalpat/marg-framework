import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { loadEnvFile } from '../core/app-folder.js'
import { type LoadedConfig, loadConfig } from '../core/config.js'
import type { AppCode } from '../core/discovery.js'
import { outputFolder } from './serve.js'

/** An app, loaded for a command like `marg migrate`: its folder, its code and its config. */
export interface CommandApp {
  /** The app folder (with package.json and .env). */
  readonly folder: string
  /** The code the command uses: the TypeScript source, or the compiled `dist/` without it. */
  readonly code: AppCode
  readonly config: LoadedConfig
}

/**
 * Loads `.env` and the config of the app in `appFolder`. Commands use the TypeScript source when
 * it is there (Node removes the types itself), so `marg migrate` needs no compile step; a
 * production server that only has `dist/` uses the compiled files.
 */
export async function loadCommandApp(appFolder: string, command: string): Promise<CommandApp> {
  const code = commandAppCode(appFolder, command)
  loadEnvFile(appFolder)
  const config = await loadConfig(code)
  return { folder: appFolder, code, config }
}

function commandAppCode(appFolder: string, command: string): AppCode {
  if (existsSync(join(appFolder, 'bootstrap', 'app.ts'))) {
    return { directory: appFolder, extension: '.ts' }
  }
  const compiled = join(appFolder, outputFolder)
  if (existsSync(join(compiled, 'bootstrap', 'app.js'))) {
    return { directory: compiled, extension: '.js' }
  }
  throw new Error(`Run \`marg ${command}\` inside a Marg app (a folder with bootstrap/app.ts).`)
}

let typeScriptSourceReady = false

/**
 * Lets Node import the app's TypeScript source directly. Node removes the types itself; this hook
 * adds what Node does not do: app files import each other as `./app.js` (the TypeScript rule for
 * ES modules), so a missing `.js` next to a `.ts` file means the `.ts` file.
 */
export function useTypeScriptSource() {
  if (typeScriptSourceReady) return
  typeScriptSourceReady = true
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context)
      } catch (error) {
        const fromApp =
          context.parentURL !== undefined && !context.parentURL.includes('/node_modules/')
        if (
          fromApp &&
          (error as { code?: string }).code === 'ERR_MODULE_NOT_FOUND' &&
          /^\.\.?\//.test(specifier) &&
          specifier.endsWith('.js')
        ) {
          return nextResolve(`${specifier.slice(0, -'.js'.length)}.ts`, context)
        }
        throw error
      }
    },
  })
}
