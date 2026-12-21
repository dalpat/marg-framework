import { existsSync, readFileSync } from 'node:fs'
import {
  createServer,
  type IncomingMessage,
  request,
  type Server,
  type ServerResponse,
} from 'node:http'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEnv } from 'node:util'
import { frontendPageHeader } from '../core/frontend.js'
import { wantsJson } from '../core/wants-json.js'
import { frontendPage } from '../vite/index.js'
import { serve } from './serve.js'

/** The Vite config files `marg dev` and `marg build` look for. No file: the app has no frontend. */
const viteConfigFiles = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs']

/** The app's Vite config file, if it has a frontend. */
export function findViteConfig(appFolder: string) {
  return viteConfigFiles.map((file) => join(appFolder, file)).find((file) => existsSync(file))
}

/**
 * `marg dev`: the backend (like `marg serve`) and Vite together, on one URL.
 *
 * `marg dev` listens on `PORT` itself and never restarts. Vite runs inside it, at `/build/`
 * (its hot reload too). Every other request goes to the app, which runs on a free local port
 * and restarts when files change. A page request no route takes comes back marked, and gets
 * Vite's page. So the browser only ever sees one origin: cookies and CSRF work as in
 * production, and a backend restart does not touch hot reload.
 */
export async function dev(appFolder: string) {
  const viteConfig = findViteConfig(appFolder)
  // No frontend (`marg new --frontend=none`): `marg dev` is `marg serve`.
  if (viteConfig === undefined) return serve(appFolder)
  if (!existsSync(join(appFolder, 'bootstrap', 'app.ts'))) {
    throw new Error('Run `marg dev` inside a Marg app (a folder with bootstrap/app.ts).')
  }

  const port = publicPort(appFolder)
  const url = `http://localhost:${port}`
  const server = createServer()
  const app = new AppTarget()
  const { createServer: createViteServer } = await loadVite(appFolder)
  const vite = await createViteServer({
    root: appFolder,
    configFile: viteConfig,
    appType: 'custom',
    server: { middlewareMode: true, hmr: { server }, port },
  })
  if (vite.config.base === '/') {
    await vite.close()
    throw new Error(
      "Vite's `base` is '/', so it would take every path. Add marg() (from 'marg/vite') to the " +
        "plugins in vite.config.ts, or set `base: '/build/'`.",
    )
  }

  /** Vite's page (resources/views/app.html, with hot reload), with the app's headers. */
  const sendPage = async (
    incoming: IncomingMessage,
    response: ServerResponse,
    headers: Header[],
  ) => {
    try {
      const html = readFileSync(join(appFolder, frontendPage), 'utf8')
      const page = await vite.transformIndexHtml(incoming.url ?? '/', html)
      response.writeHead(200, [
        ...headers.flat(),
        'Content-Type',
        'text/html; charset=utf-8',
        'Cache-Control',
        'no-cache',
      ])
      response.end(page)
    } catch (error) {
      response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      response.end(`marg dev could not make the page from ${frontendPage}:\n${String(error)}`)
    }
  }

  server.on('request', async (incoming: IncomingMessage, response: ServerResponse) => {
    // Vite's files and its hot reload live under its base (/build/), like the built files.
    if ((incoming.url ?? '/').startsWith(vite.config.base)) {
      vite.middlewares(incoming, response, () => {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end('Not found')
      })
      return
    }
    const appPort = await app.waitForPort()
    if (appPort === undefined) {
      response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
      response.end('The app is not running: see the terminal of `marg dev`.')
      return
    }
    forward(incoming, response, appPort, (headers) => void sendPage(incoming, response, headers))
  })

  try {
    await listen(server, port)
  } catch (error) {
    await vite.close()
    throw (error as { code?: string }).code === 'EADDRINUSE'
      ? new Error(`Port ${port} is in use. Stop the other server, or change PORT in .env.`)
      : error
  }
  console.log(`\nmarg dev: open ${url} (the app + Vite, with hot reload)`)

  try {
    await serve(appFolder, {
      env: { MARG_DEV_URL: url },
      onAppStarting: () => app.starting(),
      onAppListening: (appPort) => app.listening(appPort),
      onAppStopped: () => app.stopped(),
    })
  } finally {
    await vite.close()
    server.closeAllConnections()
    await new Promise((done) => server.close(done))
  }
}

/** Where the app runs now. While it (re)starts, requests wait for it. */
class AppTarget {
  private port: number | undefined
  private state: 'starting' | 'listening' | 'stopped' = 'starting'
  private waiting: (() => void)[] = []

  starting() {
    this.state = 'starting'
    this.port = undefined
  }

  listening(port: number) {
    this.state = 'listening'
    this.port = port
    this.wake()
  }

  stopped() {
    this.state = 'stopped'
    this.port = undefined
    this.wake()
  }

  /** The app's port, or `undefined` when it is not running (it crashed, or took a minute). */
  async waitForPort() {
    if (this.state === 'starting') {
      await new Promise<void>((done) => {
        const timer = setTimeout(done, 60_000)
        this.waiting.push(() => {
          clearTimeout(timer)
          done()
        })
      })
    }
    return this.port
  }

  private wake() {
    for (const done of this.waiting.splice(0)) done()
  }
}

/** A header as it was sent: name and value. */
type Header = [name: string, value: string]

/** Headers that belong to one connection, not to the answer. */
const connectionHeaders = ['connection', 'keep-alive', 'transfer-encoding']

/**
 * Sends the request to the app and its answer back, as they are (cookies included). An answer
 * marked as a page goes to `page`, with the app's headers. While the app restarts, a 503: in
 * Marg's JSON shape for `/api` (and clients that ask for JSON). @internal
 */
export function forward(
  incoming: IncomingMessage,
  response: ServerResponse,
  appPort: number,
  page: (headers: Header[]) => void,
) {
  const toApp = request(
    {
      host: '127.0.0.1',
      port: appPort,
      method: incoming.method,
      path: incoming.url,
      headers: incoming.headers,
    },
    (answer) => {
      const headers: Header[] = []
      for (let index = 0; index < answer.rawHeaders.length; index += 2) {
        headers.push([answer.rawHeaders[index] as string, answer.rawHeaders[index + 1] as string])
      }
      const without = (names: readonly string[]) =>
        headers.filter(([name]) => !names.includes(name.toLowerCase()))
      if (answer.headers[frontendPageHeader] !== undefined) {
        answer.resume()
        page(without([...connectionHeaders, frontendPageHeader, 'content-length', 'content-type']))
        return
      }
      response.writeHead(
        answer.statusCode ?? 502,
        answer.statusMessage,
        without(connectionHeaders).flat(),
      )
      answer.pipe(response)
    },
  )
  toApp.on('error', () => {
    if (response.headersSent) {
      response.destroy()
      return
    }
    const message = 'The app is restarting.'
    if (wantsJson(incoming)) {
      response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ message }))
      return
    }
    response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
    response.end(`${message} If it stays like this, see the terminal of \`marg dev\`.`)
  })
  incoming.pipe(toApp)
}

/** `PORT` from the environment or `.env` (like `Config.app.port`), else 3000. */
function publicPort(appFolder: string) {
  const envFile = join(appFolder, '.env')
  const fromFile = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')).PORT : undefined
  const text = process.env.PORT ?? fromFile ?? '3000'
  const port = Number(text)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be a port number, like PORT=3000 (it is '${text}').`)
  }
  return port
}

/**
 * Listens on the local address only, like Vite and `artisan serve`: in development, Vite serves
 * the app's files.
 */
function listen(server: Server, port: number) {
  return new Promise<void>((done, fail) => {
    server.once('error', fail)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', fail)
      done()
    })
  })
}

/** The app's own Vite (from its node_modules), so its version is the app's choice. */
async function loadVite(appFolder: string): Promise<typeof import('vite')> {
  const require = createRequire(join(appFolder, 'package.json'))
  let file: string
  try {
    file = require.resolve('vite')
  } catch {
    throw new Error('Vite is not installed in this app. Run `pnpm install` (or `npm install`).')
  }
  return import(pathToFileURL(file).href)
}
