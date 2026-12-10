import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync, unwatchFile, watchFile } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'

/** The folder the TypeScript compiler writes to (`outDir` in the app's tsconfig.json). */
export const outputFolder = 'dist'

/** TypeScript prints these lines when a compile in watch mode starts and when it is done. */
const compileStarted = /Starting (incremental )?compilation/
const compileDone = /Found \d+ errors?\. Watching for file changes\./

/**
 * `marg serve`: the TypeScript compiler watches the app and compiles it to `dist/`. After each
 * compile, Node (re)starts the app. Returns when the user stops it (Ctrl+C).
 */
export async function serve(appFolder: string) {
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
  const app = new AppProcess(appFolder)

  let restartTimer: NodeJS.Timeout | undefined
  let compiled = false
  createInterface({ input: compiler.stdout }).on('line', (line) => {
    console.log(line)
    const text = stripVTControlCharacters(line)
    // A new compile started: wait for it, and restart once after the last one.
    if (compileStarted.test(text)) clearTimeout(restartTimer)
    if (compileDone.test(text)) {
      compiled = true
      clearTimeout(restartTimer)
      restartTimer = setTimeout(() => app.restart(), 200)
    }
  })

  // The compiler does not watch .env, so Marg does (like `artisan serve`): a change restarts the app.
  const envFile = join(appFolder, '.env')
  watchFile(envFile, { interval: 500 }, () => {
    if (!compiled) return
    clearTimeout(restartTimer)
    restartTimer = setTimeout(() => app.restart(), 200)
  })

  await new Promise<void>((done) => {
    let stopping = false
    const stop = async () => {
      if (stopping) return
      stopping = true
      unwatchFile(envFile)
      clearTimeout(restartTimer)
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

/** The app, running in its own Node process so it can be restarted. */
class AppProcess {
  private child: ChildProcess | undefined
  private starts = 0
  private restarts = Promise.resolve()
  private closed = false

  constructor(private readonly appFolder: string) {}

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
    await this.stop()
    if (this.closed) return
    this.starts += 1
    console.log(this.starts === 1 ? '\nStarting the app…' : '\nFiles changed. Restarting the app…')
    const runner = join(import.meta.dirname, 'run-app.js')
    const bootstrapFile = join(this.appFolder, outputFolder, 'bootstrap', 'app.js')
    const child = spawn(process.execPath, ['--enable-source-maps', runner, bootstrapFile], {
      cwd: this.appFolder,
      stdio: 'inherit',
    })
    child.once('exit', (code, signal) => {
      if (this.child !== child) return
      this.child = undefined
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
