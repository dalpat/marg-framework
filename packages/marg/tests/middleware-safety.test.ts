/**
 * Middleware in an app with no global middleware and an APP_GUARD of its own
 * (fixtures/middleware-plain-app), and a forgotten `return` in a real process: one request must
 * never stop the server.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { type RunningApp, startApp } from '../src/core/index.js'
import { margPackage, requireBuiltMarg } from './cli-helpers.js'

describe('an app with no global middleware and its own APP_GUARD', () => {
  let app: RunningApp

  beforeAll(async () => {
    const bootstrap = join(import.meta.dirname, 'fixtures/middleware-plain-app/bootstrap/app.ts')
    app = await startApp(bootstrap, { port: 0, logs: false })
  })

  afterAll(async () => {
    await app.close()
  })

  test('a controller that returns response(body, 201): the same with or without middleware', async () => {
    for (const path of ['/api/made', '/api/made-with']) {
      const response = await fetch(`${app.url}${path}`)
      expect(response.status).toBe(201)
      expect(await response.json()).toEqual({ made: true })
      expect(response.headers.get('x-made')).toBe('yes')
    }
  })

  test('auth answers guests before an APP_GUARD that reads request.user', async () => {
    const guest = await fetch(`${app.url}/api/admin`)
    expect(guest.status).toBe(401)
    expect(await guest.json()).toEqual({ message: 'Unauthenticated.' })

    const member = await fetch(`${app.url}/api/admin`, { headers: { 'X-User': 'Ada' } })
    expect(member.status).toBe(403)

    const admin = await fetch(`${app.url}/api/admin`, {
      headers: { 'X-User': 'Ada', 'X-User-Role': 'admin' },
    })
    expect(admin.status).toBe(200)
  })
})

describe('a forgotten return, in a real process (the built Marg)', () => {
  const folders: string[] = []

  afterAll(() => {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true })
  })

  test('a 404 behind a handle() that does not return next() is a 500; the server lives on', {
    timeout: 60_000,
  }, () => {
    requireBuiltMarg()
    // Plain JavaScript, inside packages/marg (so Nest is found), with `marg` linked to the build.
    const folder = mkdtempSync(join(import.meta.dirname, '.tmp-'))
    folders.push(folder)
    mkdirSync(join(folder, 'node_modules'))
    symlinkSync(margPackage, join(folder, 'node_modules/marg'), 'dir')
    const files: Record<string, string> = {
      'package.json': '{ "type": "module" }',
      'bootstrap/app.js': "import { createApp } from 'marg/core'\nexport default createApp()\n",
      'routes/api.js': [
        "import { Route } from 'marg/http'",
        "import { PageController } from '../src/http/controllers/PageController.js'",
        "import { Forgets } from '../src/http/middleware/Forgets.js'",
        "Route.get('/missing', [PageController, 'missing']).middleware(Forgets)",
        "Route.get('/alive', [PageController, 'alive'])",
      ].join('\n'),
      'src/http/controllers/PageController.js': [
        "import { NotFoundException } from '@nestjs/common'",
        'export class PageController {',
        '  async missing() {',
        '    await new Promise((resolve) => setTimeout(resolve, 20))',
        "    throw new NotFoundException('Nothing here.')",
        '  }',
        '  alive() { return { alive: true } }',
        '}',
      ].join('\n'),
      'src/http/middleware/Forgets.js': [
        'export class Forgets {',
        '  handle(request, next) {',
        '    next()',
        '  }',
        '}',
      ].join('\n'),
      'serve.js': [
        "import { startApp } from 'marg/core'",
        "const app = await startApp(new URL('./bootstrap/app.js', import.meta.url).pathname, { port: 0, logs: false })",
        'const missing = await fetch(`${app.url}/api/missing`)',
        'await new Promise((resolve) => setTimeout(resolve, 100))',
        'const alive = await fetch(`${app.url}/api/alive`)',
        'console.log(`${missing.status} ${alive.status}`)',
        'await app.close()',
      ].join('\n'),
    }
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, file)), { recursive: true })
      writeFileSync(join(folder, file), text)
    }

    const run = spawnSync(process.execPath, ['serve.js'], { cwd: folder, encoding: 'utf8' })

    expect(run.stderr).toBe('')
    expect(run.stdout).toBe('500 200\n')
    expect(run.status).toBe(0)
  })
})
