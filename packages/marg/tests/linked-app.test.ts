/**
 * An app linked to this repo (what `marg new` makes from a checkout) has its own copy of Nest. The
 * app and Marg must still use one copy: with two, a `NotFoundException` from the app answered 500.
 * These run real processes (the built `marg`: run `pnpm build` first).
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { afterAll, beforeAll, expect, test } from 'vitest'
import {
  createLinkedApp,
  margCommand,
  margPackage,
  removeFolders,
  requireBuiltMarg,
  runMarg,
  runNode,
} from './cli-helpers.js'

const folders: string[] = []
const processes: ChildProcess[] = []
let app: string

/** What the app answers when it and Marg share one copy of Nest. */
const oneCopy = {
  missing: [404, { statusCode: 404, message: 'No such thing', error: 'Not Found' }],
  closed: [403, { statusCode: 403, message: 'Closed', error: 'Forbidden' }],
  copies: [200, { moduleRef: true, margException: true }],
}

beforeAll(() => {
  requireBuiltMarg()
  app = createLinkedApp(folders)
  const env = readFileSync(join(app, '.env.example'), 'utf8')
  writeFileSync(
    join(app, '.env'),
    env.replace(/^APP_KEY=.*$/m, 'APP_KEY=base64:aGVsbG8tbWFyZy10aGlzLWlzLWEtdGVzdC1rZXktMzI='),
  )
  write(
    'src/services/Copies.ts',
    `import { HttpException } from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import { TooManyRequestsException } from 'marg/http'

export class Copies {
  constructor(private readonly moduleRef: ModuleRef) {}

  compare() {
    return {
      moduleRef: this.moduleRef instanceof ModuleRef,
      margException: new TooManyRequestsException() instanceof HttpException,
    }
  }
}
`,
  )
  write(
    'src/http/controllers/CopiesController.ts',
    `import { ForbiddenException, NotFoundException, UseGuards } from '@nestjs/common'
import type { Copies } from '../../services/Copies.js'

class ClosedGuard {
  canActivate(): boolean {
    throw new ForbiddenException('Closed')
  }
}

export class CopiesController {
  constructor(private readonly service: Copies) {}

  missing() {
    throw new NotFoundException('No such thing')
  }

  @UseGuards(ClosedGuard)
  closed() {}

  copies() {
    return this.service.compare()
  }
}
`,
  )
  write(
    'routes/web.ts',
    `import { Route } from 'marg/http'
import { CopiesController } from '../src/http/controllers/CopiesController.js'

Route.get('/missing', [CopiesController, 'missing'])
Route.get('/closed', [CopiesController, 'closed'])
Route.get('/copies', [CopiesController, 'copies'])
`,
  )
  write(
    'src/console/Compare.ts',
    `import { command } from 'marg/console'
import { Copies } from '../services/Copies.js'

export default command('copies:compare', {
  description: 'Compares the copies of Nest',
  inject: { copies: Copies },
  handle(_input, console, { copies }) {
    console.info(JSON.stringify(copies.compare()))
  },
})
`,
  )
  write(
    'tests/feature/copies.test.ts',
    `import { expect, test } from 'marg/testing'

test('one copy', async ({ app }) => {
  for (const [path, [status, body]] of Object.entries(${JSON.stringify(oneCopy)})) {
    const response = await app.getJson('/' + path)
    expect([path, response.status, response.json()]).toEqual([path, status, body])
  }
})
`,
  )
  expect(runMarg(app, ['migrate', '--force'])).toMatchObject({ status: 0 })
}, 120_000)

afterAll(() => {
  for (const child of processes) stopGroup(child)
  removeFolders(folders)
})

function write(file: string, text: string) {
  mkdirSync(join(app, file, '..'), { recursive: true })
  writeFileSync(join(app, file), text)
}

test('the app really has its own copy of Nest', () => {
  for (const name of ['@nestjs/common', '@nestjs/core', 'rxjs', 'reflect-metadata']) {
    const copies = [app, margPackage].map((folder) =>
      realpathSync(join(folder, 'node_modules', name)),
    )
    expect(copies[0], name).not.toBe(copies[1])
  }
})

test('marg serve: Nest exceptions, guards and ModuleRef work', { timeout: 120_000 }, async () => {
  expect(await answersOf('serve')).toEqual(oneCopy)
})

test('marg build + marg start: the same', { timeout: 120_000 }, async () => {
  const build = runMarg(app, ['build'])
  expect(build.status, build.stdout + build.stderr).toBe(0)
  expect(build.stderr).toBe('')
  expect(await answersOf('start')).toEqual(oneCopy)
})

test('marg test, and Vitest without marg: the same', { timeout: 120_000 }, () => {
  const marg = runMarg(app, ['test', 'tests/feature/copies'])
  // CI turns colors on: compare the text without them.
  expect(stripVTControlCharacters(marg.stdout + marg.stderr)).toMatch(/Tests\s+1 passed \(1\)/)
  // An editor's Vitest plugin runs the app's own Vitest.
  for (const pool of ['forks', 'threads']) {
    const vitest = runNode(app, join(app, 'node_modules/vitest/vitest.mjs'), [
      'run',
      `--pool=${pool}`,
      'tests/feature/copies',
    ])
    expect(stripVTControlCharacters(vitest.output)).toMatch(/Tests\s+1 passed \(1\)/)
  }
})

test("the app's own commands and marg route:list: the same", { timeout: 120_000 }, () => {
  const own = runMarg(app, ['copies:compare'])
  expect(own.stderr).toBe('')
  expect(JSON.parse(own.stdout)).toEqual({ moduleRef: true, margException: true })

  const list = runMarg(app, ['route:list', '--path=closed', '--json'])
  expect(JSON.parse(list.stdout)).toMatchObject([{ path: '/closed', middleware: ['ClosedGuard'] }])
})

test('an app that still has two copies stops, and says what to do', { timeout: 120_000 }, () => {
  if (!existsSync(join(app, 'dist'))) expect(runMarg(app, ['build']).status).toBe(0)
  // Not started by `marg`: Node loads Marg's copy of Nest before Marg can say anything.
  write(
    'own-start.js',
    `import { startApp } from 'marg/core'
await startApp('dist/bootstrap/app.js', { port: 0 }).then(
  () => console.log('it started'),
  (error) => console.log(error.message),
)
process.exit()
`,
  )
  const { output } = runNode(app, join(app, 'own-start.js'), [])
  expect(output).toContain(
    'The app cannot start: the app and Marg use two different copies of Nest',
  )
  expect(output).toContain(`the app uses ${join(app, 'node_modules/@nestjs/common')}`)
  expect(output).toContain('Run the app with the `marg` command, in the app folder')
})

test('every marg/… entry point that can load Nest shares the packages first', () => {
  const { exports }: { exports: Record<string, unknown> } = JSON.parse(
    readFileSync(join(margPackage, 'package.json'), 'utf8'),
  )
  // `marg` (the version) and `marg/vite` load no Nest.
  const entries = Object.keys(exports).filter(
    (name) => !['.', './vite', './package.json'].includes(name),
  )
  expect(entries.length).toBeGreaterThan(8)
  for (const entry of entries) {
    const source = readFileSync(join(margPackage, 'src', entry, 'index.ts'), 'utf8')
    const [first] = /^(import|export)\b.*$/m.exec(source) ?? []
    expect(first, entry).toMatch(/^import '\.\.?\/(core\/)?app-packages\.js'$/)
  }
})

/** Starts the app with `marg <command>`, asks every path, and stops it. */
async function answersOf(command: string) {
  const port = await freePort()
  const child = spawn(process.execPath, [margCommand, command], {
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
    const answers: Record<string, unknown> = {}
    for (const path of Object.keys(oneCopy)) {
      const response = await fetch(`http://localhost:${port}/${path}`)
      answers[path] = [response.status, await response.json()]
    }
    return answers
  } finally {
    if (child.exitCode === null) {
      const stopped = new Promise((done) => child.once('exit', done))
      stopGroup(child)
      await stopped
    }
  }
}

async function waitUntilItRuns(child: ChildProcess, output: () => string) {
  for (const until = Date.now() + 60_000; Date.now() < until; ) {
    if (output().includes('The app runs at')) return
    // `marg serve` waits for file changes when the app could not start; `marg start` ends.
    if (child.exitCode !== null || output().includes('The app stopped')) break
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
