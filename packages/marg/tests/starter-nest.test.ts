/**
 * Plain Nest code in an app: Biome's autofix keeps the value imports Nest's injection needs, a
 * type erased by `import type` gets Marg's hint at start-up, the starter has Express's types, and
 * `marg dev` answers /api in Marg's shape while the app restarts.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { forward } from '../src/cli/dev.js'
import { startAppWith } from '../src/core/start-app.js'
import { biomeCommand, starter } from './cli-helpers.js'

const folders: string[] = []

afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true })
})

test('the starter’s `biome check --write` keeps a Nest provider’s value import', () => {
  const folder = mkdtempSync(join(tmpdir(), 'marg-biome-'))
  folders.push(folder)
  copyFileSync(join(starter, 'biome.json'), join(folder, 'biome.json'))
  mkdirSync(join(folder, 'src'))
  const filter = `import { type ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common'
import { HttpAdapterHost } from '@nestjs/core'

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(_error: unknown, host: ArgumentsHost) {
    this.adapterHost.httpAdapter.reply(host.switchToHttp().getResponse(), {}, 500)
  }
}
`
  writeFileSync(join(folder, 'src/AllExceptionsFilter.ts'), filter)
  const fixed = spawnSync(process.execPath, [biomeCommand, 'check', '--write', 'src'], {
    cwd: folder,
    encoding: 'utf8',
  })
  expect(fixed.status, fixed.stdout + fixed.stderr).toBe(0)
  expect(readFileSync(join(folder, 'src/AllExceptionsFilter.ts'), 'utf8')).toContain(
    "import { HttpAdapterHost } from '@nestjs/core'",
  )
})

test('a constructor type erased by `import type`: Nest’s error, plus Marg’s hint', async () => {
  const quiet = { skipEnvFile: true, quietLogs: true, database: async () => ({}) as never }
  const bootstrap = join(import.meta.dirname, 'fixtures/nest-mistakes-app/bootstrap/app.ts')
  const started = startAppWith(bootstrap, { port: 0 }, quiet)
  await expect(started).rejects.toThrow(/can't resolve dependencies of the AllExceptionsFilter/)
  await expect(started).rejects.toThrow(
    'AllExceptionsFilter: a constructor parameter type imported with `import type` is erased; ' +
      'import it as a value',
  )
})

test('the starter has the types of Express (`import type { Response } from "express"`)', () => {
  const { devDependencies } = JSON.parse(readFileSync(join(starter, 'package.json'), 'utf8'))
  expect(devDependencies['@types/express']).toMatch(/^5\.\d+\.\d+$/)
})

test('marg dev while the app restarts: /api gets 503 in Marg’s shape', async () => {
  // A port nothing listens on: the app is down.
  const closed = await listenOn(createServer())
  const appPort = (closed.address() as AddressInfo).port
  await new Promise((done) => closed.close(done))
  const proxy = await listenOn(
    createServer((incoming, response) => {
      forward(incoming, response, appPort, () => {})
    }),
  )
  try {
    const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
    const api = await fetch(`${url}/api/posts`)
    expect(api.status).toBe(503)
    expect(api.headers.get('content-type')).toContain('application/json')
    expect(await api.json()).toEqual({ message: 'The app is restarting.' })
    const page = await fetch(`${url}/dashboard`, {
      headers: { Accept: 'text/html', 'User-Agent': 'Mozilla/5.0' },
    })
    expect(page.status).toBe(503)
    expect(await page.text()).toContain('The app is restarting.')
  } finally {
    await new Promise((done) => proxy.close(done))
  }
})

function listenOn(server: Server) {
  return new Promise<Server>((done) => server.listen(0, '127.0.0.1', () => done(server)))
}
