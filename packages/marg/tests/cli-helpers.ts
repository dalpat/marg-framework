/** Starter copies linked to this marg, and running the built `marg` command in them. */
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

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

/**
 * A really linked app, like `marg new` makes from this repo: outside the repo, with
 * `node_modules/marg` linked to this package **and its own copy of Nest** (and `rxjs` and
 * `reflect-metadata`). The apps of `copyStarter` are inside the repo, so they find Marg's own copy
 * of Nest, and can't show what goes wrong with two.
 */
export function createLinkedApp(folders: string[]) {
  const folder = mkdtempSync(join(realpathSync(tmpdir()), 'marg-linked-'))
  folders.push(folder)
  cpSync(starter, folder, {
    recursive: true,
    filter: (file) => !/node_modules|dist|\.sqlite$|\/\.env$/.test(file.slice(starter.length)),
  })
  rmSync(join(folder, 'resources'), { recursive: true, force: true })
  rmSync(join(folder, 'vite.config.ts'), { force: true })

  const modules = join(folder, 'node_modules')
  mkdirSync(join(modules, '@types'), { recursive: true })
  symlinkSync(margPackage, join(modules, 'marg'), 'dir')
  const own = ['@nestjs/common', '@nestjs/config', '@nestjs/core', '@nestjs/platform-express']
  for (const name of [...own, 'reflect-metadata', 'rxjs']) {
    copyPackage(name, margPackage, modules)
  }
  // Nothing depends on which copy of these runs: a link is enough.
  const repo = resolve(margPackage, '../..')
  for (const [name, from] of [
    ['typescript', repo],
    ['vitest', repo],
    ['@types/node', repo],
    ['better-sqlite3', margPackage],
  ] as const) {
    symlinkSync(realpathSync(join(from, 'node_modules', name)), join(modules, name), 'dir')
  }
  return folder
}

/**
 * Copies a package (as the code in `from` finds it) and what it depends on into `modules`, flat
 * like npm does. A second version of a package goes inside the package that needs it.
 */
function copyPackage(name: string, from: string, modules: string, inside = modules) {
  const source = findPackage(name, from)
  if (source === undefined) return // an optional peer dependency that is not installed
  const versionIn = (folder: string) => {
    const file = join(folder, 'package.json')
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).version : undefined
  }
  const version = versionIn(source)
  let target = join(modules, name)
  if (versionIn(target) === version) return
  if (existsSync(target)) target = join(inside, name)
  if (existsSync(target)) return
  cpSync(source, target, {
    recursive: true,
    dereference: true,
    filter: (file) => !file.slice(source.length).includes('node_modules'),
  })
  const { dependencies, peerDependencies } = JSON.parse(
    readFileSync(join(source, 'package.json'), 'utf8'),
  )
  for (const dependency of Object.keys({ ...dependencies, ...peerDependencies })) {
    copyPackage(dependency, source, modules, join(target, 'node_modules'))
  }
}

function findPackage(name: string, from: string): string | undefined {
  for (let folder = from; ; folder = dirname(folder)) {
    const found = join(folder, 'node_modules', name)
    if (existsSync(found)) return realpathSync(found)
    if (dirname(folder) === folder) return undefined
  }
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
