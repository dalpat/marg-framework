import { type ChildProcess, spawn } from 'node:child_process'
import {
  existsSync,
  type FSWatcher,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unwatchFile,
  watch,
  watchFile,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'

/** The folder the TypeScript compiler writes to (`outDir` in the app's tsconfig.json). */
export const outputFolder = 'dist'

/** TypeScript prints these lines when a compile in watch mode starts and when it is done. */
const compileStarted = /Starting (incremental )?compilation/
const compileDone = /Found \d+ errors?\. Watching for file changes\./

/** What `marg dev` adds to `marg serve`: it puts its own server in front of the app. */
export interface ServeOptions {
  /** More environment variables for the app process. */
  readonly env?: Readonly<Record<string, string>>
  /** The app process is (re)starting: it takes no requests until `onAppListening`. */
  readonly onAppStarting?: () => void
  /** The app process listens on this port. */
  readonly onAppListening?: (port: number) => void
  /** The app process stopped by itself (it crashed, or could not start). */
  readonly onAppStopped?: () => void
}

/**
 * `marg serve`: the TypeScript compiler watches the app and compiles it to `dist/`. After each
 * compile, Node (re)starts the app. Returns when the user stops it (Ctrl+C).
 */
export async function serve(appFolder: string, options: ServeOptions = {}) {
  if (!existsSync(join(appFolder, 'bootstrap', 'app.ts'))) {
    throw new Error(`Run \`marg serve\` inside a Marg app (a folder with bootstrap/app.ts).`)
  }
  const typescriptCompiler = findTypeScriptCompiler(appFolder)

  // Start clean, so files deleted from src/ do not live on in dist/.
  rmSync(join(appFolder, outputFolder), { recursive: true, force: true })

  const compiler = spawn(
    process.execPath,
    [
      typescriptCompiler,
      '--project',
      'tsconfig.json',
      '--watch',
      '--preserveWatchOutput',
      ...(process.stdout.isTTY ? ['--pretty'] : []),
    ],
    { cwd: appFolder, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const app = new AppProcess(appFolder, options)
  // routes/types.ts follows the route files (and the controllers' methods, for resources): Marg
  // runs `route:types` after each compile. A changed file makes the compiler run again.
  const routeTypes = new RouteTypes(appFolder)

  let compiled = false
  const restarts = new CompileRestarts({
    routeTypes: () => routeTypes.run(),
    routeTypesWrittenAt: () => routeTypes.writtenAt(),
    outputSignature: () => outputSignature(join(appFolder, outputFolder)),
    restart: () => void app.restart(),
  })
  createInterface({ input: compiler.stdout }).on('line', (line) => {
    console.log(line)
    const text = stripVTControlCharacters(line)
    if (compileStarted.test(text)) restarts.compileStarted()
    if (compileDone.test(text)) {
      compiled = true
      restarts.compileDone()
    }
  })

  // database/types.ts follows the migrations: Marg runs `db:types` now and whenever a file in
  // database/migrations/ is added, changed or removed (no database needed, even before
  // `marg migrate`). A changed types.ts makes the compiler run again, which restarts the app.
  const { isFromDatabase } = await import('../db/types-file.js')
  const databaseTypes = new DatabaseTypes(appFolder, isFromDatabase)
  databaseTypes.run()
  const migrations = watchMigrations(appFolder, () => databaseTypes.run())

  // The compiler does not watch .env, so Marg does (like `artisan serve`): a change restarts the app.
  const envFile = join(appFolder, '.env')
  watchFile(envFile, { interval: 500 }, () => {
    if (compiled) restarts.restartSoon()
  })

  await new Promise<void>((done) => {
    let stopping = false
    const stop = async () => {
      if (stopping) return
      stopping = true
      unwatchFile(envFile)
      migrations.close()
      await databaseTypes.stop()
      await routeTypes.stop()
      restarts.stop()
      compiler.kill()
      await app.shutdown()
      done()
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    compiler.once('exit', (code) => {
      if (!stopping) console.error(`The TypeScript compiler stopped (exit code ${code}).`)
      void stop()
    })
  })
}

/** What `CompileRestarts` asks of `marg serve`. */
export interface CompileRestartHooks {
  /** Runs route:types after a compile; true when it wrote a new routes/types.ts. */
  routeTypes(): Promise<boolean>
  /** When route:types last wrote routes/types.ts (the file's time), if it did. */
  routeTypesWrittenAt(): number | undefined
  /** What the compiler wrote to dist/ (names, sizes and times): the same means nothing new. */
  outputSignature(): string
  restart(): void
}

/**
 * Decides when `marg serve` restarts the app: once, after the last compile of a change. After
 * each compile, route:types runs; when it writes a new routes/types.ts, the compiler runs again,
 * and the app restarts after that compile only.
 */
export class CompileRestarts {
  private timer: NodeJS.Timeout | undefined
  /** Restarts anyway when the compile with Marg's new routes/types.ts never comes. */
  private fallback: NodeJS.Timeout | undefined
  private compiles = 0
  private compileStartedAt = 0
  /** dist/ when the app last (re)started. */
  private startedWith: string | undefined

  constructor(private readonly hooks: CompileRestartHooks) {}

  compileStarted() {
    this.compiles++
    this.compileStartedAt = Date.now()
    clearTimeout(this.timer)
    clearTimeout(this.fallback)
  }

  compileDone() {
    clearTimeout(this.timer)
    const compile = this.compiles
    const startedAt = this.compileStartedAt
    this.timer = setTimeout(async () => {
      // A new routes/types.ts makes the compiler run again: the app restarts after that one.
      if (await this.hooks.routeTypes()) return
      // A compile that started meanwhile restarts it (one save can start two).
      if (compile !== this.compiles) return
      // This compile started before route:types wrote routes/types.ts, so it does not have the
      // new file: the compile that has it comes next, even when the compiler notices the file
      // late (a busy machine). Restarting now too would restart twice.
      const written = this.hooks.routeTypesWrittenAt()
      if (written !== undefined && startedAt < written) {
        clearTimeout(this.fallback)
        this.fallback = setTimeout(() => this.restartIfChanged(), 3000)
        return
      }
      this.restartIfChanged()
    }, 200)
  }

  /**
   * Restarts when the compiled code changed since the last start. The compiler also runs when
   * nothing the app uses changed (it watches the folders above the app for a `node_modules`
   * folder, so making any folder next to the app starts a compile): those restart nothing.
   */
  private restartIfChanged() {
    const signature = this.hooks.outputSignature()
    if (signature === this.startedWith) return
    this.startedWith = signature
    this.hooks.restart()
  }

  /** A change the compiler does not see (`.env`): restart soon. */
  restartSoon() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.startedWith = this.hooks.outputSignature()
      this.hooks.restart()
    }, 200)
  }

  stop() {
    clearTimeout(this.timer)
    clearTimeout(this.fallback)
  }
}

/** The files in a folder (recursively), each with its size and time, as one text. */
export function outputSignature(folder: string): string {
  if (!existsSync(folder)) return ''
  const lines: string[] = []
  for (const file of readdirSync(folder, { recursive: true, encoding: 'utf8' }).sort()) {
    try {
      const stats = statSync(join(folder, file))
      if (stats.isFile()) lines.push(`${file} ${stats.size} ${stats.mtimeMs}`)
    } catch {
      // Removed meanwhile: left out.
    }
  }
  return lines.join('\n')
}

/** The app, running in its own Node process so it can be restarted. */
class AppProcess {
  private child: ChildProcess | undefined
  private starts = 0
  private restarts = Promise.resolve()
  private closed = false

  constructor(
    private readonly appFolder: string,
    private readonly options: ServeOptions,
  ) {}

  /** Restarts run one after the other, so two app processes never run at once. */
  restart() {
    this.restarts = this.restarts.then(() => this.stopAndStart())
    return this.restarts
  }

  /** Stops the app for good (Ctrl+C). */
  async shutdown() {
    this.closed = true
    await this.restarts
    await this.stop()
  }

  private async stopAndStart() {
    this.options.onAppStarting?.()
    await this.stop()
    if (this.closed) return
    this.starts += 1
    console.log(this.starts === 1 ? '\nStarting the app…' : '\nFiles changed. Restarting the app…')
    const runner = join(import.meta.dirname, 'run-app.js')
    const bootstrapFile = join(this.appFolder, outputFolder, 'bootstrap', 'app.js')
    const child = spawn(process.execPath, ['--enable-source-maps', runner, bootstrapFile], {
      cwd: this.appFolder,
      // The app says on the message channel when it listens (and on which port).
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      env: { ...process.env, ...this.options.env },
    })
    child.on('message', (message: { listening?: number }) => {
      if (this.child === child && typeof message.listening === 'number') {
        this.options.onAppListening?.(message.listening)
      }
    })
    child.once('exit', (code, signal) => {
      if (this.child !== child) return
      this.child = undefined
      this.options.onAppStopped?.()
      if (signal === null) {
        console.log(`The app stopped (exit code ${code}). Waiting for file changes…`)
      }
    })
    this.child = child
  }

  private async stop() {
    const child = this.child
    if (child === undefined) return
    this.child = undefined
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = new Promise((done) => child.once('exit', done))
    child.kill('SIGTERM')
    await exited
  }
}

/**
 * Calls `changed` (once, shortly after a burst of events) when a file in `database/migrations/`
 * is added, changed or removed, also when the folder itself is made later. Returns the watcher
 * to close.
 */
export function watchMigrations(appFolder: string, changed: () => void): { close(): void } {
  const databaseFolder = join(appFolder, 'database')
  if (!existsSync(databaseFolder)) return { close() {} }
  let timer: NodeJS.Timeout | undefined
  let watcher: FSWatcher
  try {
    watcher = watch(databaseFolder, { recursive: true }, (_event, file) => {
      const name = typeof file === 'string' ? file.replaceAll('\\', '/') : ''
      if (name !== 'migrations' && !name.startsWith('migrations/')) return
      clearTimeout(timer)
      timer = setTimeout(changed, 100)
    })
  } catch {
    return { close() {} }
  }
  return {
    close() {
      clearTimeout(timer)
      watcher.close()
    },
  }
}

/**
 * Runs `marg db:types` in its own process (so the migration files are read fresh), one run at a
 * time. A request during a run makes one more run after it. A types.ts read from a database
 * (`--from-database`) is left alone: the migrations can't say what it should be.
 */
class DatabaseTypes {
  private running: ChildProcess | undefined
  private again = false
  private stopped = false

  constructor(
    private readonly appFolder: string,
    private readonly isFromDatabase: (text: string) => boolean,
  ) {}

  run() {
    // Only apps with a database (config/database.ts) have types to write.
    if (this.stopped || !existsSync(join(this.appFolder, 'config', 'database.ts'))) return
    const typesFile = join(this.appFolder, 'database', 'types.ts')
    if (existsSync(typesFile) && this.isFromDatabase(readFileSync(typesFile, 'utf8'))) {
      console.log(
        'database/types.ts was read from a database (`marg db:types --from-database`), so ' +
          '`marg serve` does not update it. After `marg migrate`, run `marg db:types --from-database`.',
      )
      return
    }
    if (this.running !== undefined) {
      this.again = true
      return
    }
    const child = spawn(process.execPath, [join(import.meta.dirname, 'bin.js'), 'db:types'], {
      cwd: this.appFolder,
      stdio: 'inherit',
    })
    this.running = child
    child.once('exit', () => {
      this.running = undefined
      if (this.again) {
        this.again = false
        this.run()
      }
    })
  }

  async stop() {
    this.stopped = true
    const child = this.running
    if (child === undefined || child.exitCode !== null) return
    await new Promise((done) => child.once('exit', done))
  }
}

/**
 * Runs `route:types` in its own process (so the route files are read fresh), from `dist/`, one
 * run at a time. Gives true when it wrote a new routes/types.ts.
 */
class RouteTypes {
  private runs: Promise<boolean> = Promise.resolve(false)
  private running: ChildProcess | undefined
  private stopped = false

  /** When this process last wrote routes/types.ts (its file time). */
  private written: number | undefined

  constructor(private readonly appFolder: string) {}

  writtenAt() {
    return this.written
  }

  run(): Promise<boolean> {
    this.runs = this.runs.then(() => this.once())
    return this.runs
  }

  private once(): Promise<boolean> {
    if (this.stopped || !existsSync(join(this.appFolder, 'routes'))) return Promise.resolve(false)
    const child = spawn(process.execPath, [join(import.meta.dirname, 'serve-route-types.js')], {
      cwd: this.appFolder,
      stdio: 'inherit',
    })
    this.running = child
    return new Promise((done) => {
      child.once('exit', (code) => {
        this.running = undefined
        if (code === 10) {
          const file = join(this.appFolder, 'routes', 'types.ts')
          this.written = existsSync(file) ? statSync(file).mtimeMs : Date.now()
        }
        done(code === 10)
      })
      child.once('error', () => done(false))
    })
  }

  async stop() {
    this.stopped = true
    const child = this.running
    if (child === undefined || child.exitCode !== null) return
    await new Promise((done) => child.once('exit', done))
  }
}

/** The app's own TypeScript compiler (from its node_modules), so its version is the app's choice. */
export function findTypeScriptCompiler(appFolder: string) {
  const require = createRequire(join(appFolder, 'package.json'))
  let packageJsonFile: string
  try {
    packageJsonFile = require.resolve('typescript/package.json')
  } catch {
    throw new Error(
      'TypeScript is not installed in this app. Run `pnpm install` (or `npm install`).',
    )
  }
  const { bin }: { bin: { tsc: string } } = JSON.parse(readFileSync(packageJsonFile, 'utf8'))
  return join(dirname(packageJsonFile), bin.tsc)
}
