/**
 * The app's own commands (`src/console/`), found automatically, and the code `marg route:list`
 * and they run.
 *
 * In development the app's code is compiled first, with the app's own TypeScript compiler, into a
 * folder of its own (`storage/framework/console-<pid>`, removed afterwards): Node's type
 * stripping cannot run decorators or `constructor(private posts: PostService)`, which controllers,
 * services and Nest modules use. In production (only `dist/`, from `marg build`) the built code
 * runs as it is, with the list `marg build` saved (no parser).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, rmdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Type } from '@nestjs/common'
import type { CommandDefinition } from '../console/command.js'
import type { AppCode } from '../core/discovery.js'
import { findTypeScriptCompiler, outputFolder } from './serve.js'

/** The app's code, ready to import, and how to clean up after. */
export interface PreparedAppCode {
  readonly appFolder: string
  readonly code: AppCode
  /** Removes the compiled copy (development). */
  cleanup(): void
}

/**
 * The app's code for a command: compiled from the source (development), or `dist/` (production,
 * when there is no source). `undefined` when the folder is not a Marg app.
 */
export function prepareAppCode(appFolder: string): PreparedAppCode | undefined {
  if (existsSync(join(appFolder, 'bootstrap', 'app.ts'))) return compileApp(appFolder)
  const built = join(appFolder, outputFolder)
  if (existsSync(join(built, 'bootstrap', 'app.js'))) {
    process.setSourceMapsEnabled(true)
    return { appFolder, code: { directory: built, extension: '.js' }, cleanup() {} }
  }
  return undefined
}

/** Where development commands compile the app to (inside the app, so its packages are found). */
export const consoleBuildFolder = join('storage', 'framework')

function compileApp(appFolder: string): PreparedAppCode {
  const folder = join(
    appFolder,
    consoleBuildFolder,
    `console-${process.pid}-${Math.random().toString(36).slice(2, 8)}`,
  )
  const cleanup = () => {
    rmSync(folder, { recursive: true, force: true })
    // storage/framework too, when nothing else is in it.
    rmdirIfEmpty(join(appFolder, consoleBuildFolder))
  }
  process.once('exit', cleanup)
  // Only the JavaScript is needed (no type check: `pnpm check` and `marg build` do that).
  const result = spawnSync(
    process.execPath,
    [
      findTypeScriptCompiler(appFolder),
      '--project',
      'tsconfig.json',
      '--outDir',
      folder,
      '--noCheck',
      '--noEmit',
      'false',
      '--incremental',
      'false',
      '--declaration',
      'false',
    ],
    { cwd: appFolder, encoding: 'utf8' },
  )
  if (!existsSync(join(folder, 'bootstrap', 'app.js'))) {
    cleanup()
    throw new Error(
      result.status === 0
        ? 'The TypeScript compiler wrote no bootstrap/app.js. Check "rootDir" and "include" in ' +
            'tsconfig.json.'
        : `The TypeScript compiler could not compile the app:\n${result.stdout}${result.stderr}`,
    )
  }
  process.setSourceMapsEnabled(true)
  return { appFolder, code: { directory: folder, extension: '.js' }, cleanup }
}

/** A command the app defines, and the file it is in. */
export interface AppCommand {
  readonly definition: CommandDefinition
  /** `src/console/PrunePosts.ts` */
  readonly file: string
}

/**
 * Finds the commands in `src/console/` (and its subfolders): each file's default export made by
 * `command()`. A name used twice, or the name of a built-in command, stops with a clear message.
 */
export async function findAppCommands(
  code: AppCode,
  builtInNames: readonly string[],
  log: (line: string) => void = (line) => console.error(line),
): Promise<AppCommand[]> {
  const folder = join(code.directory, 'src', 'console')
  if (!existsSync(folder)) return []
  const { isCommand } = await import('../console/command.js')
  const files = readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith(code.extension) && !file.endsWith(`.d${code.extension}`))
    .sort()
  const commands: AppCommand[] = []
  for (const file of files) {
    const shown = join('src', 'console', file.replace(/\.js$/, '.ts'))
    const exports: { default?: unknown } = await import(pathToFileURL(join(folder, file)).href)
    if (!isCommand(exports.default)) {
      log(
        `Note: ${shown} has no \`export default command(…)\`, so it is not a command. ` +
          'Keep other code out of src/console/.',
      )
      continue
    }
    commands.push({ definition: exports.default, file: shown })
  }

  const problems: string[] = []
  for (const { definition, file } of commands) {
    if (builtInNames.includes(definition.name)) {
      problems.push(
        `${file}: '${definition.name}' is a built-in marg command. Rename yours (like 'app:${definition.name.replace(/:/g, '-')}').`,
      )
    }
  }
  const byName = new Map<string, AppCommand[]>()
  for (const command of commands) {
    byName.set(command.definition.name, [...(byName.get(command.definition.name) ?? []), command])
  }
  for (const [name, same] of byName) {
    if (same.length > 1) {
      problems.push(
        `'${name}' is the name of more than one command: ${same.map(({ file }) => file).join(', ')}.`,
      )
    }
  }
  if (problems.length > 0) {
    throw new Error(
      [
        problems.length === 1
          ? 'One of your commands needs a new name:'
          : 'Some of your commands need new names:',
        ...problems.map((problem) => `  - ${problem}`),
      ].join('\n'),
    )
  }
  return commands
}

/**
 * `marg posts:prune --days=90`: finds the app's command and runs it. `undefined` when this is not
 * a Marg app (so the name is simply unknown).
 */
export async function runAppCommand(
  appFolder: string,
  name: string,
  args: readonly string[],
  builtInNames: readonly string[],
): Promise<number | undefined> {
  const prepared = prepareAppCode(appFolder)
  if (prepared === undefined) return undefined
  try {
    // Notes about files that are not commands only matter when the command is not found.
    const notes: string[] = []
    const commands = await findAppCommands(prepared.code, builtInNames, (note) => notes.push(note))
    const found = commands.find((command) => command.definition.name === name)
    if (found === undefined) {
      for (const note of notes) console.error(note)
      console.error(`There is no command '${name}'.`)
      const similar = similarNames(name, [
        ...builtInNames,
        ...commands.map((command) => command.definition.name),
      ])
      if (similar.length > 0) console.error(`Did you mean: ${similar.join(', ')}?`)
      console.error('Run `marg list` to see every command.')
      return 1
    }
    const { runCommand } = await import('../console/run.js')
    const { startConsoleApp } = await import('../core/start-app.js')
    const bootstrapFile = join(
      prepared.code.directory,
      'bootstrap',
      `app${prepared.code.extension}`,
    )
    return await runCommand(found.definition, args, {
      boot: async (inject) => {
        const app = await startConsoleApp(bootstrapFile, inject as readonly Type[])
        return {
          get: (service) => app.nest.get(service as Type, { strict: false }),
          report: (error) => app.report(error),
          close: () => app.close(),
        }
      },
    })
  } finally {
    prepared.cleanup()
  }
}

/** The app's commands, for `marg list` (empty outside an app). */
export async function listAppCommands(
  appFolder: string,
  builtInNames: readonly string[],
): Promise<readonly AppCommand[]> {
  const prepared = prepareAppCode(appFolder)
  if (prepared === undefined) return []
  try {
    return await findAppCommands(prepared.code, builtInNames)
  } finally {
    prepared.cleanup()
  }
}

/** Names that start like `name` or share its group: `post:prune` → `posts:prune`. */
function similarNames(name: string, names: readonly string[]) {
  const group = name.split(':')[0] ?? name
  return names
    .filter(
      (other) =>
        other.startsWith(name) ||
        (other.split(':')[0] ?? '').startsWith(group.replace(/s$/, '')) ||
        distance(name, other) <= 2,
    )
    .slice(0, 5)
}

/** Edit distance (Levenshtein), for "did you mean". */
function distance(a: string, b: string) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      current[j] = Math.min(
        (current[j - 1] ?? 0) + 1,
        (previous[j] ?? 0) + 1,
        (previous[j - 1] ?? 0) + cost,
      )
    }
    previous = current
  }
  return previous[b.length] ?? 0
}

function rmdirIfEmpty(folder: string) {
  try {
    rmdirSync(folder)
  } catch {
    // Not empty (another command runs), or not there.
  }
}
