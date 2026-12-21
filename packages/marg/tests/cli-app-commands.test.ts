/**
 * The app's own commands (src/console/), `marg list` and `marg route:list`, run as real processes
 * in a copy of the starter: discovery, typed input, bad input (exit 2), the app without HTTP
 * (models, Log, injection), questions with -n, exit codes, name clashes, and production (from
 * dist/, after `marg build`, without the source parser). Run `pnpm build` first.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import {
  copyStarter,
  margPackage,
  removeFolders,
  requireBuiltMarg,
  runMarg,
} from './cli-helpers.js'

const folders: string[] = []
let appFolder: string

const write = (file: string, text: string) => {
  mkdirSync(join(appFolder, file, '..'), { recursive: true })
  writeFileSync(join(appFolder, file), text)
}
const marg = (...args: string[]) => runMarg(appFolder, args)

beforeAll(() => {
  requireBuiltMarg()
  appFolder = copyStarter(folders)
  cpSync(join(appFolder, '.env.example'), join(appFolder, '.env'))
  for (const args of [
    ['key:generate'],
    ['make:model', 'Post', '-m'],
    ['make:controller', 'PostController', '--model=Post'],
  ]) {
    expect(marg(...args).status).toBe(0)
  }
  write(
    'database/migrations/2099_01_01_000000_add_title_to_posts_table.ts',
    `import { migration } from 'marg/db'

export default migration({
  up: (schema) => schema.table('posts', (table) => table.string('title').default('')),
  down: (schema) => schema.table('posts', (table) => table.dropColumn('title')),
})
`,
  )
  expect(marg('db:types').status).toBe(0)
  expect(marg('migrate').status).toBe(0)

  // A service with a constructor parameter property: Node can't strip that, so commands compile.
  write('src/services/Clock.ts', `export class Clock {\n  year() {\n    return 2026\n  }\n}\n`)
  write(
    'src/services/Greeter.ts',
    `import { Clock } from './Clock.js'

export class Greeter {
  constructor(private readonly clock: Clock) {}

  greet(name: string) {
    return \`Hello \${name}, it is \${this.clock.year()}\`
  }
}
`,
  )
  write(
    'src/console/MakePosts.ts',
    `import { command, option } from 'marg/console'
import { Post } from '../models/Post.js'

export default command('posts:make', {
  description: 'Make some posts',
  options: { count: option.number().default(1) },
  async handle({ count }, console) {
    for (let index = 0; index < count; index++) await Post.create({ title: \`Post \${index}\` })
    console.success(\`Made \${count} posts\`)
  },
})
`,
  )
  write(
    'src/console/PrunePosts.ts',
    `import { command, option } from 'marg/console'
import { Log } from 'marg/log'
import { Post } from '../models/Post.js'

export default command('posts:prune', {
  description: 'Delete posts',
  options: {
    keep: option.number().default(0).short('k').description('how many to keep'),
    dryRun: option.boolean(),
  },
  async handle({ keep, dryRun }, console) {
    const ids = (await Post.query().orderBy('id').get()).map((post) => post.id).slice(keep)
    if (dryRun) {
      console.info(\`Would delete \${ids.length}\`)
      return
    }
    const count = ids.length === 0 ? 0 : await Post.query().whereIn('id', ids).delete()
    Log.info('Pruned posts', { count })
    console.table(['Deleted', 'Left'], [[count, await Post.query().count()]])
  },
})
`,
  )
  write(
    'src/console/Greet.ts',
    `import { argument, command } from 'marg/console'
import { Greeter } from '../services/Greeter.js'

export default command('greet', {
  description: 'Say hello',
  arguments: { name: argument.string().required() },
  inject: { greeter: Greeter },
  handle({ name }, console, { greeter }) {
    console.line(greeter.greet(name))
  },
})
`,
  )
  write(
    'src/console/questions/Setup.ts',
    `import { command } from 'marg/console'

export default command('app:setup', {
  description: 'Ask a few questions',
  async handle(_input, console) {
    const name = await console.ask('App name?', { default: 'Blog' })
    const store = await console.choice('Cache store?', ['database', 'redis'], 'database')
    const sure = await console.confirm('Continue?', true)
    console.line(\`\${name} \${store} \${sure}\`)
    if (!sure) return 1
    await console.ask('Admin email?')
  },
})
`,
  )
  write(
    'src/console/ExitCodes.ts',
    `import { argument, command } from 'marg/console'

export default command('exit:with', {
  arguments: { code: argument.number().required() },
  handle({ code }) {
    if (code === 99) throw new Error('Something broke')
    return code
  },
})
`,
  )
  write('src/console/helpers.ts', `export const days = 30\n`)
  write(
    'src/http/controllers/StatusController.ts',
    `import { Controller, Get, Post } from '@nestjs/common'

@Controller('status')
export class StatusController {
  @Get()
  index() {
    return { ok: true }
  }

  @Post('hook')
  hook() {
    return { ok: true }
  }
}
`,
  )
  write(
    'bootstrap/app.ts',
    `import { createApp } from 'marg/core'

export default createApp({ csrf: { except: ['status/hook'] } })
`,
  )
  write(
    'routes/api.ts',
    `import { Route } from 'marg/http'
import { HelloController } from '../src/http/controllers/HelloController.js'
import { PostController } from '../src/http/controllers/PostController.js'

Route.get('/hello', [HelloController, 'index'])

Route.get('/posts', [PostController, 'index'])
Route.get('/posts/:post', [PostController, 'show'])

Route.group({ middleware: ['auth'] }, () => {
  Route.post('/posts', [PostController, 'store'])
  Route.put('/posts/:post', [PostController, 'update'])
  Route.delete('/posts/:post', [PostController, 'destroy'])
})
`,
  )
}, 120_000)

afterAll(() => removeFolders(folders))

describe('your own commands', () => {
  test('marg list shows the built-in and the app commands, grouped', () => {
    const { status, stdout, stderr } = marg('list')
    expect(status).toBe(0)
    expect(stdout).toMatch(/\n {2}greet +Say hello\n/)
    expect(stdout).toMatch(/\n app\n {2}app:setup +Ask a few questions\n/)
    expect(stdout).toMatch(
      /\n posts\n {2}posts:make +Make some posts\n {2}posts:prune +Delete posts\n/,
    )
    expect(stdout).toMatch(/\n make\n {2}make:command /)
    // A file in src/console without a command is pointed out.
    expect(stderr).toContain(
      'Note: src/console/helpers.ts has no `export default command(…)`, so it is not a command.',
    )
  })

  test('models and Log work; the output is the command own (no SQL lines)', () => {
    let result = marg('posts:make', '--count=3')
    expect(result.stdout).toBe('Made 3 posts\n')
    expect(result.status).toBe(0)

    result = marg('posts:prune', '--dry-run')
    expect(result.stdout).toBe('Would delete 3\n')

    result = marg('posts:prune', '-k', '1')
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('  Deleted  Left\n  -------  ----\n  2        1\n')
    expect(result.stderr).toMatch(/INFO: Pruned posts \{"count":2\}\n/)
    expect(result.stderr).not.toContain('DEBUG')
  })

  test('bad input stops with exit code 2 and a message; --help shows the options', () => {
    let result = marg('posts:prune', '--keep=abc')
    expect(result.status).toBe(2)
    expect(result.stderr).toBe(
      "The option --keep must be a number, got 'abc'.\nRun `marg posts:prune --help` to see what it takes.\n",
    )
    result = marg('greet')
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('The argument <name> is required.')

    result = marg('posts:prune', '--help')
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(`Delete posts

Usage:
  marg posts:prune [options]

Options:
  -k, --keep=<number>   how many to keep (default: 0)
      --dry-run
  -n, --no-interaction  ask no questions (use the defaults)
  -h, --help            show this help
`)
  })

  test('injection: a service (with a constructor parameter property) made by Nest', () => {
    const result = marg('greet', 'Ada')
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe('Hello Ada, it is 2026\n')
    expect(result.status).toBe(0)
  })

  test('questions take their defaults with -n (and without a terminal); no default stops it', () => {
    const result = marg('app:setup', '-n')
    expect(result.stdout).toBe('Blog database true\n')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('The command asks "Admin email?", but questions are off')
  })

  test('exit codes: the returned number; a thrown error is 1 with its message and place', () => {
    expect(marg('exit:with', '0').status).toBe(0)
    expect(marg('exit:with', '3').status).toBe(3)
    const result = marg('exit:with', '99')
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(
      /^Error: Something broke\n {2}at .*src\/console\/ExitCodes\.ts:\d+/,
    )
  })

  test('a thrown error goes through the report hooks of bootstrap/app.ts, and the log', () => {
    const bootstrap = join(appFolder, 'bootstrap/app.ts')
    const original = readFileSync(bootstrap, 'utf8')
    write(
      'bootstrap/app.ts',
      `import { createApp } from 'marg/core'

export default createApp({
  errors: {
    report: [[Error, (error) => void process.stdout.write(\`Reported: \${error.message}\\n\`)]],
  },
})
`,
    )
    try {
      const result = marg('exit:with', '99')
      expect(result.status).toBe(1)
      expect(result.stdout).toBe('Reported: Something broke\n')
      expect(result.stderr).toMatch(/^Error: Something broke\n/)
      // And a log line, like Laravel (cron runs have no terminal).
      expect(result.stderr).toMatch(/ERROR: \[Console\] Something broke/)
    } finally {
      writeFileSync(bootstrap, original)
    }
  })

  test('an unknown name suggests close ones', () => {
    const result = marg('post:prune')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("There is no command 'post:prune'.")
    expect(result.stderr).toContain('Did you mean: posts:make, posts:prune?')
  })

  test('a command with the name of a built-in one stops with a clear message', () => {
    write(
      'src/console/Migrate.ts',
      `import { command } from 'marg/console'\n\nexport default command('migrate', { handle() {} })\n`,
    )
    try {
      const result = marg('greet', 'Ada')
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(
        "src/console/Migrate.ts: 'migrate' is a built-in marg command. Rename yours (like 'app:migrate').",
      )
    } finally {
      rmSync(join(appFolder, 'src/console/Migrate.ts'))
    }
  })

  test('the compiled copy is removed after each command', () => {
    marg('greet', 'Ada')
    expect(existsSync(join(appFolder, 'storage', 'framework'))).toBe(false)
  })
})

describe('marg route:list', () => {
  test('a table of every route: route files and Nest decorators, web or api, csrf.except', () => {
    const { status, stdout } = marg('route:list')
    expect(status).toBe(0)
    // Binds: the route parameters that route model binding fills (show(post: Post), …).
    expect(stdout).toBe(`
  Method  Path              Binds  Kind          Action                  Middleware
  ------  ----------------  -----  ------------  ----------------------  ----------
  GET     /api/hello               api           HelloController.index
  GET     /api/posts               api           PostController.index
  POST    /api/posts               api           PostController.store    auth
  GET     /api/posts/:post  :post  api           PostController.show
  PUT     /api/posts/:post  :post  api           PostController.update   auth
  DELETE  /api/posts/:post  :post  api           PostController.destroy  auth
  GET     /status                  web           StatusController.index
  POST    /status/hook             web, no CSRF  StatusController.hook

  Showing 8 routes

  web: cookies + CSRF. api: Bearer tokens, no CSRF (cookies + CSRF from your own frontend).
  Binds: route model binding, :post(slug) when not by id; not scoped: no nested check.
  no CSRF: the path is in csrf.except (bootstrap/app.ts).

`)
  })

  test('--path and --method filter; --json is for scripts', () => {
    const filtered = marg('route:list', '--path=posts/', '--method=put')
    expect(filtered.stdout).toContain(
      'PUT     /api/posts/:post  :post  api   PostController.update',
    )
    expect(filtered.stdout).toContain('Showing 1 route\n')

    const json = marg('route:list', '--json', '--method=GET')
    const route = (path: string, action: string, kind: 'web' | 'api') => ({
      method: 'GET',
      path,
      action,
      middleware: [],
      kind,
      csrfExcept: false,
    })
    expect(JSON.parse(json.stdout)).toEqual([
      route('/api/hello', 'HelloController.index', 'api'),
      route('/api/posts', 'PostController.index', 'api'),
      {
        ...route('/api/posts/:post', 'PostController.show', 'api'),
        bindings: [{ parameter: 'post', model: 'Post', column: 'id' }],
      },
      route('/status', 'StatusController.index', 'web'),
    ])
    expect(JSON.parse(marg('route:list', '--json', '--path=hook').stdout)).toMatchObject([
      { method: 'POST', path: '/status/hook', kind: 'web', csrfExcept: true },
    ])
    expect(marg('route:list', '--path=nothing').stdout).toBe('No routes match.\n')
  })
})

describe('production', () => {
  test('after marg build, commands and route:list run from dist/ without the source parser', {
    timeout: 120_000,
  }, () => {
    // The routes above replaced the starter's (and its names): routes/types.ts follows.
    expect(marg('route:types').status).toBe(0)
    const build = marg('build')
    expect(build.stderr).toBe('')
    expect(build.status).toBe(0)

    // A server with only what a deploy has: dist/, the database, .env and the packages.
    const server = join(appFolder, '..', `${appFolder.split('/').at(-1)}-server`)
    folders.push(server)
    for (const part of ['dist', 'package.json', '.env', 'database/database.sqlite']) {
      cpSync(join(appFolder, part), join(server, part), { recursive: true })
    }
    mkdirSync(join(server, 'node_modules'))
    symlinkSync(margPackage, join(server, 'node_modules/marg'), 'dir')
    const withoutParser = [
      '--import',
      'data:text/javascript,import{registerHooks}from"node:module";registerHooks({resolve(s,c,n){if(s==="oxc-parser")throw new Error("The parser was loaded");return n(s,c)}})',
    ]

    const greet = runMarg(server, ['greet', 'Grace'], { nodeOptions: withoutParser })
    expect(greet.stderr).toBe('')
    expect(greet.stdout).toBe('Hello Grace, it is 2026\n')

    const prune = runMarg(server, ['posts:prune', '--dry-run'], { nodeOptions: withoutParser })
    expect(prune.stdout).toBe('Would delete 1\n')

    const routes = runMarg(server, ['route:list', '--json'], { nodeOptions: withoutParser })
    expect(JSON.parse(routes.stdout)).toHaveLength(8)

    // The check works: without the saved list, Marg would need the parser.
    rmSync(join(server, 'dist/bootstrap/cache/injection.json'))
    const needsParser = runMarg(server, ['greet', 'Grace'], { nodeOptions: withoutParser })
    expect(needsParser.status).toBe(1)
    expect(needsParser.stderr).toContain('The parser was loaded')
  })
})
