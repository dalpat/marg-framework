/**
 * Errors in production: `marg build` (which warns about APP_DEBUG=true on a server), then
 * `marg start` from dist/, with a render and a report hook in bootstrap/app.ts. These run real
 * processes (the built `marg`: run `pnpm build` first).
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { afterAll, beforeAll, expect, test } from 'vitest'
import {
  copyStarter,
  margCommand,
  removeFolders,
  requireBuiltMarg,
  runMarg,
} from './cli-helpers.js'

const folders: string[] = []
const processes: ChildProcess[] = []
let app: string
let buildOutput: string

const controller = `import { abort } from 'marg/http'
import { QuotaExceeded } from '../../errors/QuotaExceeded.js'

export class FailController {
  broken(): never {
    throw new Error('The disk at /srv is full')
  }

  quota(): never {
    throw new QuotaExceeded(25)
  }

  missing(): never {
    abort(404, 'No such order.')
  }
}
`

const quotaExceeded = `export class QuotaExceeded extends Error {
  constructor(readonly limit: number) {
    super(\`The quota of \${limit} is used up.\`)
  }
}
`

const bootstrap = `import { createApp } from 'marg/core'
import { Log } from 'marg/log'
import { response } from 'marg/http'
import { QuotaExceeded } from '../src/errors/QuotaExceeded.js'

export default createApp({
  errors: {
    report: [[QuotaExceeded, (error) => Log.critical(\`Reported quota of \${error.limit}\`)]],
    render: [[QuotaExceeded, (error) => response({ message: error.message, limit: error.limit }, 409)]],
  },
})
`

beforeAll(() => {
  requireBuiltMarg()
  app = copyStarter(folders)
  const env = readFileSync(join(app, '.env.example'), 'utf8')
  writeFileSync(
    join(app, '.env'),
    env
      .replace(/^APP_KEY=.*$/m, 'APP_KEY=base64:aGVsbG8tbWFyZy10aGlzLWlzLWEtdGVzdC1rZXktMzI=')
      .replace(/^APP_ENV=.*$/m, 'APP_ENV=production')
      .replace(/^APP_DEBUG=.*$/m, 'APP_DEBUG=true'),
  )
  writeFileSync(join(app, 'src/http/controllers/FailController.ts'), controller)
  mkdirSync(join(app, 'src/errors'))
  writeFileSync(join(app, 'src/errors/QuotaExceeded.ts'), quotaExceeded)
  writeFileSync(join(app, 'bootstrap/app.ts'), bootstrap)
  const routes = join(app, 'routes/api.ts')
  writeFileSync(
    routes,
    `${readFileSync(routes, 'utf8')}
import { FailController } from '../src/http/controllers/FailController.js'
Route.get('/broken', [FailController, 'broken'])
Route.get('/quota', [FailController, 'quota'])
Route.get('/missing', [FailController, 'missing'])
`,
  )
  expect(runMarg(app, ['migrate', '--force'])).toMatchObject({ status: 0 })
  expect(runMarg(app, ['route:types'])).toMatchObject({ status: 0 })
  const build = runMarg(app, ['build'])
  expect(build.status, build.stderr).toBe(0)
  buildOutput = stripVTControlCharacters(`${build.stdout}${build.stderr}`)
}, 120_000)

afterAll(() => {
  for (const child of processes) stopGroup(child)
  removeFolders(folders)
})

test('marg build warns about APP_DEBUG=true on a server', () => {
  expect(buildOutput).toContain('Warning: APP_DEBUG=true with APP_ENV=production')
})

test('marg start: one shape, the hooks, and the debug warning', { timeout: 120_000 }, async () => {
  const port = await freePort()
  const run = async (debug: string) => {
    const child = spawn(process.execPath, [margCommand, 'start'], {
      cwd: app,
      env: { ...process.env, PORT: String(port), APP_DEBUG: debug, LOG_LEVEL: 'warning' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    })
    processes.push(child)
    let output = ''
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (chunk) => {
        output += chunk
      })
    }
    await waitUntilItRuns(child, () => output)
    const stop = async () => {
      if (child.exitCode === null) {
        const stopped = new Promise((done) => child.once('exit', done))
        stopGroup(child)
        await stopped
      }
    }
    return { output: () => stripVTControlCharacters(output), stop }
  }
  const get = async (path: string) => {
    const response = await fetch(`http://localhost:${port}${path}`)
    return { status: response.status, body: await response.json() }
  }

  const quiet = await run('false')
  try {
    expect(await get('/api/broken')).toEqual({ status: 500, body: { message: 'Server Error' } })
    expect(await get('/api/missing')).toEqual({ status: 404, body: { message: 'No such order.' } })
    expect(await get('/api/nothing')).toEqual({ status: 404, body: { message: 'Not Found' } })
    expect(await get('/api/quota')).toEqual({
      status: 409,
      body: { message: 'The quota of 25 is used up.', limit: 25 },
    })
    expect(quiet.output()).toContain('Reported quota of 25')
    expect(quiet.output()).toContain('The disk at /srv is full')
    expect(quiet.output()).not.toContain('APP_DEBUG=true with APP_ENV=production')
  } finally {
    await quiet.stop()
  }

  const debug = await run('true')
  try {
    expect(debug.output()).toContain('APP_DEBUG=true with APP_ENV=production')
    const broken = await get('/api/broken')
    expect(broken.body).toMatchObject({
      message: 'The disk at /srv is full',
      exception: 'Error',
      file: expect.stringContaining('FailController'),
    })
  } finally {
    await debug.stop()
  }
})

async function waitUntilItRuns(child: ChildProcess, output: () => string) {
  for (const until = Date.now() + 60_000; Date.now() < until; ) {
    if (output().includes('The app runs at')) return
    if (child.exitCode !== null) break
    await new Promise((done) => setTimeout(done, 100))
  }
  throw new Error(`The app did not start. Output:\n${output()}`)
}

/** Ctrl+C in a terminal signals the whole process group. */
function stopGroup(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  try {
    process.kill(-child.pid, 'SIGINT')
  } catch {
    // Already gone.
  }
}

async function freePort() {
  const server = createServer()
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as { port: number }
  await new Promise((done) => server.close(done))
  return port
}
