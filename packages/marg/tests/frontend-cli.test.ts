import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'

// These tests run the real `marg` command (the built one: run `pnpm build` first) on a copy of
// fixtures/frontend-app, with Vite from the repo's node_modules.
const margPackage = resolve(import.meta.dirname, '..')
const margCommand = join(margPackage, 'dist/cli/bin.js')
const html = { accept: 'text/html,*/*;q=0.8' }

const folders: string[] = []
const processes: ChildProcess[] = []

beforeAll(() => {
  if (!existsSync(margCommand)) throw new Error('Run `pnpm build` first: these tests run dist/.')
})

afterEach(() => {
  for (const child of processes.splice(0)) stopGroup(child, 'SIGKILL')
})

afterAll(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

/** A copy of the fixture inside tests/ (so it finds the packages), linked to this marg. */
function copyApp() {
  const folder = mkdtempSync(join(import.meta.dirname, '.tmp-frontend-cli-'))
  folders.push(folder)
  cpSync(join(import.meta.dirname, 'fixtures/frontend-app'), folder, { recursive: true })
  mkdirSync(join(folder, 'node_modules'))
  symlinkSync(margPackage, join(folder, 'node_modules/marg'), 'dir')
  return folder
}

/** Runs `marg <command>` in its own process group (like a terminal), keeping its output. */
function runMarg(folder: string, command: string, port: number) {
  const child = spawn(process.execPath, [margCommand, command], {
    cwd: folder,
    env: {
      ...process.env,
      PORT: String(port),
      APP_ENV: 'testing',
      LOG_LEVEL: 'warning',
      APP_KEY: 'base64:aGVsbG8tbWFyZy10aGlzLWlzLWEtdGVzdC1rZXktMzI=',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  processes.push(child)
  const output = { text: '' }
  child.stdout?.on('data', (chunk) => {
    output.text += chunk
  })
  child.stderr?.on('data', (chunk) => {
    output.text += chunk
  })
  return { child, output }
}

/** Ctrl+C in a terminal signals the whole process group. */
function stopGroup(child: ChildProcess, signal: NodeJS.Signals) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  try {
    process.kill(-child.pid, signal)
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

/** Waits until `check` gives a value (it may throw meanwhile), up to `seconds`. */
async function waitFor<T>(
  what: string,
  check: () => Promise<T | undefined>,
  output: { text: string },
  seconds = 60,
): Promise<T> {
  const until = Date.now() + seconds * 1000
  while (Date.now() < until) {
    try {
      const value = await check()
      if (value !== undefined) return value
    } catch {
      // Not yet.
    }
    await new Promise((done) => setTimeout(done, 200))
  }
  throw new Error(`Timed out waiting for ${what}. Output:\n${output.text}`)
}

describe('marg build and marg start', () => {
  const folder = copyApp()

  test('marg build compiles the backend to dist/ and the frontend to public/build/', () => {
    const result = spawnSync(process.execPath, [margCommand, 'build'], {
      cwd: folder,
      encoding: 'utf8',
    })

    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(result.stdout).toContain('Built the frontend in public/build/.')
    expect(existsSync(join(folder, 'dist/bootstrap/app.js'))).toBe(true)
    expect(existsSync(join(folder, 'dist/resources'))).toBe(false)
    const manifest = JSON.parse(readFileSync(join(folder, 'public/build/manifest.json'), 'utf8'))
    const entry = manifest['resources/views/app.html']
    expect(entry).toMatchObject({ isEntry: true, file: expect.stringMatching(/^assets\/.+\.js$/) })
    expect(existsSync(join(folder, 'public/build', entry.file))).toBe(true)
    const page = readFileSync(join(folder, 'public/build/index.html'), 'utf8')
    expect(page).toContain(`src="/build/${entry.file}"`)
    expect(existsSync(join(folder, 'public/build/resources'))).toBe(false)
  })

  test('marg start serves the built app: assets, client-side routes, JSON 404s', async () => {
    const port = await freePort()
    const { output } = runMarg(folder, 'start', port)
    const url = `http://localhost:${port}`
    await waitFor(
      'marg start',
      async () => (await fetch(`${url}/api/hello`)).ok || undefined,
      output,
    )

    const [asset] = readdirSync(join(folder, 'public/build/assets')).filter((file) =>
      file.endsWith('.js'),
    )
    const assetResponse = await fetch(`${url}/build/assets/${asset}`)
    expect(assetResponse.status).toBe(200)
    expect(assetResponse.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')

    const built = readFileSync(join(folder, 'public/build/index.html'), 'utf8')
    for (const path of ['/', '/dashboard']) {
      const response = await fetch(`${url}${path}`, { headers: html })
      expect(response.status, path).toBe(200)
      expect(await response.text(), path).toBe(built)
    }

    const unknownApi = await fetch(`${url}/api/nope`, { headers: html })
    expect(unknownApi.status).toBe(404)
    expect(await unknownApi.json()).toMatchObject({ message: 'Cannot GET /api/nope' })
    expect(output.text).toContain(`The app runs at ${url}`)
  })
})

test('marg dev: one URL for the app and Vite; a backend restart keeps Vite and hot reload', {
  timeout: 120_000,
}, async () => {
  const folder = copyApp()
  const port = await freePort()
  const { child, output } = runMarg(folder, 'dev', port)
  const url = `http://localhost:${port}`

  await waitFor(
    'the app behind marg dev',
    async () => (await fetch(`${url}/api/hello`)).ok || undefined,
    output,
  )
  expect(await (await fetch(`${url}/api/hello`)).json()).toEqual({ message: 'Hello from Marg' })

  // A page: Vite's page, with its hot reload client, from the same URL.
  const page = await (await fetch(`${url}/some/page`, { headers: html })).text()
  expect(page).toContain('<script type="module" src="/build/@vite/client"></script>')
  expect(page).toContain('src="/build/resources/js/main.ts"')
  expect(await (await fetch(`${url}/build/resources/js/main.ts`)).text()).toContain(
    'Hello from the frontend',
  )
  const unknownApi = await fetch(`${url}/api/nope`, { headers: html })
  expect(unknownApi.status).toBe(404)

  // Through marg dev, the app still knows its own frontend (PORT, and the Host it passes on):
  // its /api requests get the session cookie; a tool with no Origin and another site get none.
  const sessionCookie = (response: Response) =>
    response.headers.getSetCookie().some((cookie) => cookie.startsWith('marg_session='))
  for (const origin of [url, `http://127.0.0.1:${port}`]) {
    expect(sessionCookie(await fetch(`${url}/api/hello`, { headers: { origin } })), origin).toBe(
      true,
    )
  }
  expect(sessionCookie(await fetch(`${url}/api/hello`, { headers: { referer: `${url}/` } }))).toBe(
    true,
  )
  expect((await fetch(`${url}/api/hello`)).headers.getSetCookie()).toEqual([])
  const otherSite = await fetch(`${url}/api/hello`, { headers: { origin: 'https://evil.example' } })
  expect(otherSite.headers.getSetCookie()).toEqual([])

  // The browser's hot reload connection.
  const socket = new WebSocket(`ws://localhost:${port}/build/`, 'vite-hmr')
  let socketClosed = false
  socket.addEventListener('close', () => {
    socketClosed = true
  })
  await new Promise((done, fail) => {
    socket.addEventListener('open', done)
    socket.addEventListener('error', fail)
  })

  // A backend change: the app restarts, Vite and the connection stay.
  const controller = join(folder, 'src/http/controllers/HelloController.ts')
  writeFileSync(controller, readFileSync(controller, 'utf8').replace('Hello from Marg', 'Changed'))
  await waitFor(
    'the restarted app',
    async () => {
      const body = (await (await fetch(`${url}/api/hello`)).json()) as { message?: string }
      return body.message === 'Changed' || undefined
    },
    output,
  )
  expect(output.text).toContain('Restarting the app')
  expect(child.exitCode).toBeNull()
  expect(socketClosed).toBe(false)
  expect((await fetch(`${url}/build/@vite/client`)).status).toBe(200)
  socket.close()

  // Ctrl+C stops everything.
  const exited = new Promise((done) => child.once('exit', done))
  stopGroup(child, 'SIGINT')
  await exited
  await expect(fetch(`${url}/api/hello`)).rejects.toThrow()
})
