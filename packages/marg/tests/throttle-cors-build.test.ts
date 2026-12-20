/**
 * Rate limits and CORS in production: `marg build`, then `marg start` from dist/ (no TypeScript
 * source is read), with the starter's own config/cors.ts and the database cache store. These run
 * real processes (the built `marg`: run `pnpm build` first).
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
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

beforeAll(() => {
  requireBuiltMarg()
  app = copyStarter(folders)
  const env = readFileSync(join(app, '.env.example'), 'utf8')
  writeFileSync(
    join(app, '.env'),
    env.replace(/^APP_KEY=.*$/m, 'APP_KEY=base64:aGVsbG8tbWFyZy10aGlzLWlzLWEtdGVzdC1rZXktMzI='),
  )
  const routes = join(app, 'routes/api.ts')
  writeFileSync(
    routes,
    readFileSync(routes, 'utf8')
      .replace("import { Route } from 'marg/http'", "import { Route, Throttle } from 'marg/http'")
      .replace(
        "Route.get('/hello', [HelloController, 'index'])",
        "Route.get('/hello', [HelloController, 'index']).middleware(Throttle.perMinute(2))",
      ),
  )
  writeFileSync(
    join(app, 'bootstrap/app.ts'),
    `import { createApp } from 'marg/core'
import { Throttle } from 'marg/http'

export default createApp({ middleware: { api: [Throttle.perMinute(100)] } })
`,
  )
  expect(runMarg(app, ['migrate', '--force'])).toMatchObject({ status: 0 })
  const build = runMarg(app, ['build'])
  expect(build.status, build.stderr).toBe(0)
}, 120_000)

afterAll(() => {
  for (const child of processes) stopGroup(child)
  removeFolders(folders)
})

test('marg route:list shows the limits', () => {
  const list = runMarg(app, ['route:list', '--path=hello', '--json'])
  expect(list.status, list.stderr).toBe(0)
  expect(JSON.parse(list.stdout)).toEqual([
    {
      method: 'GET',
      path: '/api/hello',
      action: 'HelloController.index',
      middleware: ['Throttle:100/minute', 'Throttle:2/minute'],
      kind: 'api',
      csrfExcept: false,
    },
  ])
})

test('marg start: the limit, and CORS from config/cors.ts', { timeout: 120_000 }, async () => {
  const port = await freePort()
  const child = spawn(process.execPath, [margCommand, 'start'], {
    cwd: app,
    env: { ...process.env, PORT: String(port), LOG_LEVEL: 'critical' },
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
  try {
    await waitUntilItRuns(child, () => output)
    const url = `http://localhost:${port}/api/hello`

    const answers = []
    for (let i = 0; i < 3; i++) {
      const response = await fetch(url)
      answers.push([
        response.status,
        response.headers.get('x-ratelimit-limit'),
        response.headers.get('x-ratelimit-remaining'),
        await response.json(),
      ])
    }
    expect(answers).toEqual([
      [200, '2', '1', { message: 'Hello from Marg' }],
      [200, '2', '0', { message: 'Hello from Marg' }],
      [429, '2', '0', { message: 'Too Many Attempts.' }],
    ])

    const preflight = await fetch(url, {
      method: 'OPTIONS',
      headers: { Origin: 'https://other.example', 'Access-Control-Request-Method': 'POST' },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*')
    expect(preflight.headers.get('access-control-allow-methods')).toBe('POST')
  } finally {
    if (child.exitCode === null) {
      const stopped = new Promise((done) => child.once('exit', done))
      stopGroup(child)
      await stopped
    }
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
