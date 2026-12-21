/**
 * `routes/types.ts`: the named routes, for the types of `route()`. Written by `marg route:types`
 * (from the route files, like `database/types.ts` from the migrations), committed, checked by
 * `--check` and `marg build`, refreshed by `marg serve`, and shipped by the starter. Then the
 * production path: `marg build`, `marg start`, and `route()` in a controller. The CLI tests run
 * the built `marg` (run `pnpm build` first).
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { basename, join, resolve } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { readRouteTypes, renderRouteTypes } from '../src/core/route-types-file.js'
import {
  copyStarter,
  margCommand,
  removeFolders,
  requireBuiltMarg,
  runMarg,
  runNode,
  typescriptCompiler,
} from './cli-helpers.js'

const folders: string[] = []
const processes: ChildProcess[] = []

afterAll(() => {
  for (const child of processes) stopGroup(child)
  removeFolders(folders)
})

describe('the file', () => {
  test('one line per name (sorted): its path and its parameters; none: a short note', () => {
    expect(
      renderRouteTypes([
        { name: 'posts.show', path: '/api/posts/:post', parameters: ['post'], optional: [] },
        { name: 'home', path: '/', parameters: [], optional: [] },
        { name: 'files', path: '/files{/:folder}', parameters: [], optional: ['folder'] },
        {
          name: 'comments.show',
          path: '/api/posts/:post/comments/:comment',
          parameters: ['post', 'comment'],
          optional: [],
        },
      ]),
    ).toBe(`// The named routes of the app, from routes/api.ts and routes/web.ts (\`marg route:types\`).
// Generated: do not edit, and commit it. \`marg serve\` updates it when a route changes;
// \`marg route:types --check\` fails when it is out of date.

declare module 'marg/http' {
  interface RouteNames {
    'comments.show': { path: '/api/posts/:post/comments/:comment'; parameters: 'post' | 'comment' }
    files: { path: '/files{/:folder}'; parameters: never; optional: 'folder' }
    home: { path: '/'; parameters: never }
    'posts.show': { path: '/api/posts/:post'; parameters: 'post' }
  }
}

export {}
`)
    expect(
      renderRouteTypes([]),
    ).toBe(`// The named routes of the app, from routes/api.ts and routes/web.ts (\`marg route:types\`).
// Generated: do not edit, and commit it. \`marg serve\` updates it when a route changes;
// \`marg route:types --check\` fails when it is out of date.

// No named routes yet. Name one with .name('posts.index'), or use Route.resource().

export {}
`)
  })

  test('bound models: imported as types, per route, and per parameter (RouteModels)', () => {
    const post = { from: '../src/models/Post.js', exportName: 'Post', className: 'Post' }
    const otherPost = { from: '../src/blog/Post.js', exportName: 'default', className: 'Post' }
    const comment = {
      from: '../src/models/Comment.js',
      exportName: 'Comment',
      className: 'Comment',
    }
    expect(
      renderRouteTypes(
        [
          {
            name: 'posts.comments.show',
            path: '/api/posts/:post/comments/:comment',
            parameters: ['post', 'comment'],
            optional: [],
            models: [
              { parameter: 'post', ...post },
              { parameter: 'comment', ...comment },
            ],
          },
          { name: 'posts.index', path: '/api/posts', parameters: [], optional: [] },
        ],
        [
          { parameter: 'post', ...post },
          { parameter: 'comment', ...comment },
          { parameter: 'post', ...otherPost },
        ],
      ),
    ).toBe(`// The named routes of the app, from routes/api.ts and routes/web.ts (\`marg route:types\`).
// Generated: do not edit, and commit it. \`marg serve\` updates it when a route changes;
// \`marg route:types --check\` fails when it is out of date.

import type Post from '../src/blog/Post.js'
import type { Comment } from '../src/models/Comment.js'
import type { Post as Post2 } from '../src/models/Post.js'

declare module 'marg/http' {
  interface RouteNames {
    'posts.comments.show': {
      path: '/api/posts/:post/comments/:comment'
      parameters: 'post' | 'comment'
      models: { post: Post2; comment: Comment }
    }
    'posts.index': { path: '/api/posts'; parameters: never }
  }

  interface RouteModels {
    comment: Comment
    post: Post | Post2
  }
}
`)
  })

  test('a binding with a problem is reported, not left out of the file', async () => {
    const appFolder = join(import.meta.dirname, 'fixtures', 'binding-mistakes-app')
    await expect(readRouteTypes({ directory: appFolder, extension: '.ts' })).rejects.toThrow(
      'The app cannot start: route model binding has 2 problems.',
    )
  })

  test.each(['routes-app', 'testing-app', 'binding-app'])(
    'the fixture %s’s file (the names the tests use) is up to date',
    async (fixture) => {
      const appFolder = join(import.meta.dirname, 'fixtures', fixture)
      const { routes, models } = await readRouteTypes({ directory: appFolder, extension: '.ts' })
      expect(readFileSync(join(appFolder, 'routes/types.ts'), 'utf8')).toBe(
        renderRouteTypes(routes, models),
      )
    },
  )

  test('the starter ships the file, up to date (with and without the auth routes)', async () => {
    const starter = resolve(import.meta.dirname, '../../../starter')
    const appFolder = join(
      import.meta.dirname,
      `.tmp-route-types-${process.pid}-${Math.random().toString(36).slice(2)}`,
    )
    cpSync(starter, appFolder, {
      recursive: true,
      filter: (file) => !/node_modules|dist|\.sqlite$/.test(file),
    })
    vi.stubEnv('APP_ENV', 'local')
    try {
      const { routes, models } = await readRouteTypes({ directory: appFolder, extension: '.ts' })
      expect(readFileSync(join(starter, 'routes/types.ts'), 'utf8')).toBe(
        renderRouteTypes(routes, models),
      )
      // Named like a Laravel starter kit.
      expect(routes.map((route) => route.name).sort()).toEqual([
        'login',
        'logout',
        'register',
        'tokens.destroy',
        'tokens.index',
        'tokens.store',
        'user',
      ])
    } finally {
      vi.unstubAllEnvs()
      rmSync(appFolder, { recursive: true, force: true })
    }
  })
})

describe('marg route:types, --check and marg build', () => {
  let app: string
  const read = (file: string) => readFileSync(join(app, file), 'utf8')
  const nameHello = () => {
    const routes = join(app, 'routes/api.ts')
    writeFileSync(
      routes,
      read('routes/api.ts').replace(
        "Route.get('/hello', [HelloController, 'index'])",
        "Route.get('/hello', [HelloController, 'index']).name('hello')",
      ),
    )
  }

  beforeAll(requireBuiltMarg)
  beforeEach(() => {
    app = copyStarter(folders)
  })

  test('--check passes on a new app; a new name makes it fail, and writes nothing', () => {
    expect(runMarg(app, ['route:types', '--check'])).toMatchObject({
      status: 0,
      stdout: 'routes/types.ts matches the routes.\n',
    })

    nameHello()
    const before = read('routes/types.ts')
    const check = runMarg(app, ['route:types', '--check'])
    expect(check.status).toBe(1)
    expect(check.stdout).toBe(
      'routes/types.ts does not match the routes:\n' +
        '  hello: missing from routes/types.ts\n' +
        'Run `marg route:types`, then commit it.\n',
    )
    expect(read('routes/types.ts')).toBe(before)

    expect(runMarg(app, ['route:types'])).toMatchObject({
      status: 0,
      stdout: 'Wrote routes/types.ts from the routes.\n',
    })
    expect(read('routes/types.ts')).toContain(
      "    hello: { path: '/api/hello'; parameters: never }\n",
    )
    expect(runMarg(app, ['route:types'])).toMatchObject({
      status: 0,
      stdout: 'routes/types.ts is up to date.\n',
    })

    // A changed path, and a name that is gone.
    writeFileSync(
      join(app, 'routes/api.ts'),
      read('routes/api.ts').replace(
        "Route.get('/hello', [HelloController, 'index']).name('hello')",
        "Route.get('/hello/:who', [HelloController, 'index']).name('hello')\n" +
          "Route.get('/hi', [HelloController, 'index']).name('hi')",
      ),
    )
    runMarg(app, ['route:types'])
    writeFileSync(
      join(app, 'routes/api.ts'),
      read('routes/api.ts')
        .replace("'/hello/:who'", "'/hello'")
        .replace("Route.get('/hi', [HelloController, 'index']).name('hi')\n", ''),
    )
    expect(runMarg(app, ['route:types', '--check']).stdout).toBe(
      'routes/types.ts does not match the routes:\n' +
        '  hello: routes/types.ts has /api/hello/:who, the routes give /api/hello\n' +
        '  hi: in routes/types.ts, but not in the routes\n' +
        'Run `marg route:types`, then commit it.\n',
    )
  })

  test('an app made before named routes (no file) passes until it names a route', () => {
    rmSync(join(app, 'routes/types.ts'))
    writeFileSync(
      join(app, 'routes/api.ts'),
      read('routes/api.ts').replace(/\.name\('[^']*'\)/g, ''),
    )
    expect(runMarg(app, ['route:types', '--check'])).toMatchObject({
      status: 0,
      stdout: 'No named routes, so routes/types.ts is not needed.\n',
    })
    nameHello()
    expect(runMarg(app, ['route:types', '--check'])).toMatchObject({
      status: 1,
      stdout: 'routes/types.ts does not exist. Run `marg route:types`, then commit it.\n',
    })
  })

  test('two routes with one name: the command says which', () => {
    nameHello()
    writeFileSync(
      join(app, 'routes/api.ts'),
      `${read('routes/api.ts')}\nRoute.get('/hello-again', [HelloController, 'index']).name('hello')\n`,
    )
    const result = runMarg(app, ['route:types'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      "Two routes are named 'hello': GET /api/hello (HelloController.index, routes/api.ts) and " +
        'GET /api/hello-again (HelloController.index, routes/api.ts). Give each route its own name.',
    )
  })

  test('a typo in a name, or a missing parameter, is a TypeScript error in the app', () => {
    nameHello()
    writeFileSync(
      join(app, 'routes/api.ts'),
      read('routes/api.ts').replace(
        "Route.get('/hello', [HelloController, 'index']).name('hello')",
        "Route.get('/hello/:who', [HelloController, 'index']).name('hello')",
      ),
    )
    runMarg(app, ['route:types'])
    const file = join(app, 'src/links.ts')
    writeFileSync(
      file,
      "import { route } from 'marg/http'\n\nexport const ok = route('hello', { who: 'ada' })\n",
    )
    expect(runNode(app, typescriptCompiler, ['--noEmit']).output).toBe('')

    writeFileSync(
      file,
      "import { route } from 'marg/http'\n\nexport const typo = route('helo', { who: 'ada' })\nexport const missing = route('hello', {})\n",
    )
    const result = runNode(app, typescriptCompiler, ['--noEmit'])
    expect(result.status).not.toBe(0)
    expect(result.output).toMatch(
      /src\/links\.ts\(3,\d+\): error TS2345: Argument of type '"helo"'/,
    )
    expect(result.output).toMatch(/src\/links\.ts\(4,\d+\): error TS2345:/)
    expect(result.output).toContain("Property 'who' is missing")
  })

  test('marg build shows Marg’s own route and binding errors first (before stale files and tsc)', () => {
    // A model parameter named unlike the route parameter, on a new named route: routes/types.ts is
    // stale too, and the method has a TypeScript error.
    writeFileSync(
      join(app, 'src/http/controllers/ReportController.ts'),
      `import type { User } from '../../models/User.js'

export class ReportController {
  report(item: User) {
    const wrong: number = 'text'
    return { item, wrong }
  }
}
`,
    )
    writeFileSync(
      join(app, 'routes/api.ts'),
      read('routes/api.ts')
        .replace(
          "import { Route } from 'marg/http'\n",
          "import { Route } from 'marg/http'\nimport { ReportController } from '../src/http/controllers/ReportController.js'\n",
        )
        .concat("\nRoute.get('/reports/:user', [ReportController, 'report']).name('report')\n"),
    )
    const build = runMarg(app, ['build'])
    expect(build.status).toBe(1)
    const output = `${build.stdout}${build.stderr}`
    expect(output).toContain(
      "ReportController.report, parameter 'item': `User` is a model, so Marg binds it from the " +
        'route parameter of the same name, but the route GET /api/reports/:user has no :item.',
    )
    expect(output).not.toContain('routes/types.ts does not match')
    expect(output).not.toContain('error TS')
  })

  test('marg build stops when the file does not match the routes', () => {
    nameHello()
    const build = runMarg(app, ['build'])
    expect(build.status).toBe(1)
    expect(build.stderr).toContain(
      'routes/types.ts does not match the routes:\n' +
        '  hello: missing from routes/types.ts\n' +
        'Run `marg route:types`, then commit it.',
    )
  })

  test('route:list shows the names (and --json has them)', () => {
    nameHello()
    const json = runMarg(app, ['route:list', '--path=hello', '--json'])
    expect(JSON.parse(json.stdout)).toEqual([
      {
        method: 'GET',
        path: '/api/hello',
        name: 'hello',
        action: 'HelloController.index',
        middleware: [],
        kind: 'api',
        csrfExcept: false,
      },
    ])
    const table = runMarg(app, ['route:list', '--path=hello'])
    expect(table.stdout).toMatch(/Method\s+Path\s+Name\s+Kind\s+Action\s+Middleware/)
    expect(table.stdout).toMatch(/GET\s+\/api\/hello\s+hello\s+api\s+HelloController\.index/)
  })

  test('production: marg build, then marg start; route() in a controller', {
    timeout: 120_000,
  }, async () => {
    nameHello()
    writeFileSync(
      join(app, 'src/http/controllers/LinkController.ts'),
      `import { route } from 'marg/http'

export class LinkController {
  index() {
    return { hello: route('hello'), relative: route('hello', { page: 2 }, { absolute: false }) }
  }

  show() {
    return { link: 'any' }
  }

  special() {
    return { link: 'special' }
  }
}
`,
    )
    writeFileSync(
      join(app, 'routes/api.ts'),
      read('routes/api.ts')
        .replace(
          "import { Route } from 'marg/http'\n",
          "import { Route } from 'marg/http'\nimport { LinkController } from '../src/http/controllers/LinkController.js'\n",
        )
        .concat(
          "\nRoute.get('/links', [LinkController, 'index'])\n" +
            "Route.get('/links/:key', [LinkController, 'show'])\n" +
            "Route.get('/links/special', [LinkController, 'special'])\n",
        ),
    )
    writeFileSync(
      join(app, '.env'),
      read('.env.example').replace(
        /^APP_KEY=.*$/m,
        'APP_KEY=base64:aGVsbG8tbWFyZy10aGlzLWlzLWEtdGVzdC1rZXktMzI=',
      ),
    )
    expect(runMarg(app, ['route:types']).status).toBe(0)
    expect(runMarg(app, ['migrate', '--force']).status).toBe(0)
    const build = runMarg(app, ['build'])
    expect(build.status, build.stderr).toBe(0)
    // Production has no TypeScript source.
    rmSync(join(app, 'src'), { recursive: true })
    rmSync(join(app, 'routes'), { recursive: true })

    const port = await freePort()
    const child = spawn(process.execPath, [margCommand, 'start'], {
      cwd: app,
      env: { ...process.env, PORT: String(port), LOG_LEVEL: 'critical' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    })
    processes.push(child)
    let output = ''
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => (output += chunk))
    try {
      await waitFor(
        () => output.includes('The app runs at'),
        () => output,
        child,
      )
      const response = await fetch(`http://localhost:${port}/api/links`)
      expect(await response.json()).toEqual({
        hello: `http://localhost:${port}/api/hello`,
        relative: '/api/hello?page=2',
      })
      // The most specific route wins in production too.
      const special = await fetch(`http://localhost:${port}/api/links/special`)
      expect(await special.json()).toEqual({ link: 'special' })
    } finally {
      await stop(child)
    }
  })
})

test('marg serve writes routes/types.ts when a route gets a name', {
  timeout: 120_000,
}, async () => {
  requireBuiltMarg()
  const app = copyStarter(folders)
  const read = (file: string) => readFileSync(join(app, file), 'utf8')
  writeFileSync(
    join(app, '.env'),
    read('.env.example').replace(
      /^APP_KEY=.*$/m,
      'APP_KEY=base64:aGVsbG8tbWFyZy10aGlzLWlzLWEtdGVzdC1rZXktMzI=',
    ),
  )
  expect(runMarg(app, ['migrate', '--force']).status).toBe(0)
  const port = await freePort()
  const child = spawn(process.execPath, [margCommand, 'serve'], {
    cwd: app,
    env: { ...process.env, PORT: String(port), LOG_LEVEL: 'critical', NO_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  processes.push(child)
  let output = ''
  // Each line with its time, so a failure shows the order of compiles, route:types and restarts.
  const started = Date.now()
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => {
      output += String(chunk).replace(/^(?=.)/gm, () => `[${Date.now() - started} ms] `)
    })
  }
  try {
    // The first start must be over before the edit, or its lines count as the restart's.
    await waitFor(
      () => output.includes('The app runs at'),
      () => output,
      child,
    )
    writeFileSync(
      join(app, 'routes/api.ts'),
      read('routes/api.ts').replace(
        "Route.get('/hello', [HelloController, 'index'])",
        "Route.get('/hello', [HelloController, 'index']).name('hello')",
      ),
    )
    const before = output.length
    await waitFor(
      () => read('routes/types.ts').includes("hello: { path: '/api/hello'; parameters: never }"),
      () => output,
      child,
    )
    // One restart for the change: the new routes/types.ts makes the compiler run again, and the
    // app restarts after that compile only.
    await waitFor(
      () => output.slice(before).includes('Files changed. Restarting the app'),
      () => output,
      child,
    )
    const restarted = output.indexOf('Files changed. Restarting the app', before)
    await waitFor(
      () => output.slice(restarted).includes('The app runs at'),
      () => output,
      child,
    )
    // CI: other tests make folders next to the app, and the compiler (which watches there for a
    // node_modules folder) compiles again. That compile writes nothing new: no restart.
    const compiles = () =>
      output.match(/Found \d+ errors?\. Watching for file changes\./g)?.length ?? 0
    const compiled = compiles()
    mkdirSync(join(app, '..', `${basename(app)}-next-to-it`))
    folders.push(join(app, '..', `${basename(app)}-next-to-it`))
    await waitFor(
      () => compiles() > compiled,
      () => output,
      child,
    )
    await new Promise((wait) => setTimeout(wait, 3000))
    const restarts = output.slice(before).match(/Files changed\. Restarting the app/g)
    expect(restarts, output.slice(before)).toHaveLength(1)
  } finally {
    await stop(child)
  }
})

async function waitFor(done: () => boolean, output: () => string, child: ChildProcess) {
  for (const until = Date.now() + 60_000; Date.now() < until; ) {
    if (done()) return
    if (child.exitCode !== null) break
    await new Promise((wait) => setTimeout(wait, 100))
  }
  throw new Error(`Timed out. Output:\n${output()}`)
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const stopped = new Promise((done) => child.once('exit', done))
  stopGroup(child)
  await stopped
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

function freePort() {
  return new Promise<number>((done, fail) => {
    const server = createServer()
    server.once('error', fail)
    server.listen(0, () => {
      const address = server.address()
      server.close(() => done(typeof address === 'object' && address !== null ? address.port : 0))
    })
  })
}
