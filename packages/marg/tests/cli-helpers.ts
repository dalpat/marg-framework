/** Starter copies linked to this marg, and running the built `marg` command in them. */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const margPackage = resolve(import.meta.dirname, '..')
export const margCommand = join(margPackage, 'dist/cli/bin.js')
export const starter = resolve(margPackage, '../../starter')
export const typescriptCompiler = resolve(margPackage, '../../node_modules/typescript/bin/tsc')
export const biomeCommand = resolve(margPackage, '../../node_modules/@biomejs/biome/bin/biome')

/** Throws when `marg` is not built: these tests run `dist/`. */
export function requireBuiltMarg() {
  if (!existsSync(margCommand)) throw new Error('Run `pnpm build` first: these tests run dist/.')
}

/**
 * A copy of the starter inside tests/ (so it finds the packages), with `node_modules/marg`
 * linked to this package. `frontend: false` leaves out resources/ and vite.config.ts.
 */
export function copyStarter(folders: string[], { frontend = false } = {}) {
  const folder = mkdtempSync(join(import.meta.dirname, '.tmp-cli-'))
  folders.push(folder)
  cpSync(starter, folder, {
    recursive: true,
    filter: (file) => !/node_modules|dist|\.sqlite$|\/\.env$/.test(file),
  })
  if (!frontend) {
    rmSync(join(folder, 'resources'), { recursive: true, force: true })
    rmSync(join(folder, 'vite.config.ts'), { force: true })
  }
  mkdirSync(join(folder, 'node_modules'))
  symlinkSync(margPackage, join(folder, 'node_modules/marg'), 'dir')
  return folder
}

/** Runs the built `marg` in `folder`. */
export function runMarg(
  folder: string,
  args: readonly string[],
  options: { env?: Record<string, string>; nodeOptions?: readonly string[] } = {},
) {
  const result = spawnSync(
    process.execPath,
    [...(options.nodeOptions ?? []), margCommand, ...args],
    {
      cwd: folder,
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', ...options.env },
    },
  )
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

/** Runs a Node script (tsc, biome) in `folder`. */
export function runNode(folder: string, script: string, args: readonly string[]) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: folder, encoding: 'utf8' })
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

export function removeFolders(folders: string[]) {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
}
