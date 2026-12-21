/**
 * Route model binding in production: `marg build` saves the parameter types, and `marg start`
 * binds from dist/ with no TypeScript source to read (src/ is moved away first). A starter copy
 * with posts and comments, a nested resource and route() with a model. These run real processes
 * (the built `marg`: run `pnpm build` first).
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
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

const files: Record<string, string> = {
  'database/migrations/2026_12_21_000001_create_blog_tables.ts': `import { migration } from 'marg/db'

export default migration({
  up: async (schema) => {
    await schema.create('posts', (table) => {
      table.id()
      table.string('title')
      table.string('slug').unique()
    })
    await schema.create('comments', (table) => {
      table.id()
      table.foreignId('post_id').constrained()
      table.string('body')
    })
  },
  down: async (schema) => {
    await schema.drop('comments')
    await schema.drop('posts')
  },
})
`,
  'src/models/Post.ts': `import { Model } from 'marg/orm'
import { Comment } from './Comment.js'

export class Post extends Model<'posts'> {
  static override timestamps = false
  static override routeKey = 'slug'

  comments() {
    return this.hasMany(Comment)
  }
}
`,
  'src/models/Comment.ts': `import { Model } from 'marg/orm'
import { Post } from './Post.js'

export class Comment extends Model<'comments'> {
  static override timestamps = false

  post() {
    return this.belongsTo(Post)
  }
}
`,
  'src/http/controllers/PostController.ts': `import { route } from 'marg/http'
import type { Post } from '../../models/Post.js'

export class PostController {
  show(post: Post) {
    return { title: post.title, url: route('posts.show', { post }, { absolute: false }) }
  }
}
`,
  'database/seeders/DatabaseSeeder.ts': `import { seeder } from 'marg/orm'
import { Comment } from '../../src/models/Comment.js'
import { Post } from '../../src/models/Post.js'

export default seeder(async () => {
  const hello = await Post.create({ title: 'Hello', slug: 'hello' })
  const other = await Post.create({ title: 'Other', slug: 'other' })
  await Comment.create({ postId: hello.id, body: 'On hello' })
  await Comment.create({ postId: other.id, body: 'On other' })
})
`,
}

beforeAll(() => {
  requireBuiltMarg()
  app = copyStarter(folders)
  const env = readFileSync(join(app, '.env.example'), 'utf8')
  writeFileSync(
    join(app, '.env'),
    env.replace(/^APP_KEY=.*$/m, 'APP_KEY=base64:aGVsbG8tbWFyZy10aGlzLWlzLWEtdGVzdC1rZXktMzI='),
  )
  for (const [file, text] of Object.entries(files)) writeFileSync(join(app, file), text)
  // The generated controller takes only the comment: show(comment: Comment).
  const made = runMarg(app, ['make:controller', 'CommentController', '--model=Comment'])
  expect(made.status, made.stderr).toBe(0)
  expect(readFileSync(join(app, 'src/http/controllers/CommentController.ts'), 'utf8')).toContain(
    '  async show(comment: Comment) {',
  )
  writeFileSync(
    join(app, 'src/policies/CommentPolicy.ts'),
    `import type { Comment } from '../models/Comment.js'
import type { User } from '../models/User.js'

export class CommentPolicy {
  viewAny(_user: User | null) {
    return true
  }

  view(_user: User | null, _comment: Comment) {
    return true
  }

  create(_user: User) {
    return false
  }

  update(_user: User, _comment: Comment) {
    return false
  }

  delete(_user: User, _comment: Comment) {
    return false
  }
}
`,
  )
  // What a new app fills in once the table has columns.
  const store = join(app, 'src/http/requests/StoreCommentRequest.ts')
  writeFileSync(
    store,
    readFileSync(store, 'utf8')
      .replace(
        "import { FormRequest } from 'marg/http'",
        "import { FormRequest } from 'marg/http'\nimport { rule } from 'marg/validation'",
      )
      .replace(
        '      // title: rule.string().required().max(255), (rule is from marg/validation)',
        '      postId: rule.integer().required(),\n      body: rule.string().required(),',
      ),
  )
  const routes = join(app, 'routes/api.ts')
  writeFileSync(
    routes,
    readFileSync(routes, 'utf8').replace(
      "import { AuthController } from '../src/http/controllers/AuthController.js'\n",
      "import { AuthController } from '../src/http/controllers/AuthController.js'\n" +
        "import { CommentController } from '../src/http/controllers/CommentController.js'\n" +
        "import { PostController } from '../src/http/controllers/PostController.js'\n",
    ) +
      "\nRoute.apiResource('/posts', PostController)\n" +
      "Route.apiResource('/posts.comments', CommentController)\n",
  )
  for (const command of [['db:types'], ['route:types'], ['migrate', '--force'], ['db:seed']]) {
    const result = runMarg(app, command)
    expect(result.status, `${command.join(' ')}: ${result.stdout}${result.stderr}`).toBe(0)
  }
  expect(readFileSync(join(app, 'routes/types.ts'), 'utf8')).toContain(
    "    'posts.show': { path: '/api/posts/:post'; parameters: 'post'; models: { post: Post } }\n",
  )
  const build = runMarg(app, ['build'])
  expect(build.status, `${build.stdout}${build.stderr}`).toBe(0)
}, 180_000)

afterAll(() => {
  for (const child of processes) stopGroup(child)
  removeFolders(folders)
})

test('marg start binds from dist/ alone: routeKey, 404s, the nested check, route()', {
  timeout: 120_000,
}, async () => {
  // Production reads the list marg build saved, never the source.
  renameSync(join(app, 'src'), join(app, 'src-moved'))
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
    const call = async (path: string) => {
      const response = await fetch(`http://localhost:${port}/api${path}`)
      return [response.status, await response.json()]
    }
    expect(await call('/posts/hello')).toEqual([200, { title: 'Hello', url: '/api/posts/hello' }])
    expect(await call('/posts/1')).toEqual([
      404,
      { message: 'No Post found.', error: 'Not Found', statusCode: 404 },
    ])
    expect(await call('/posts/hello/comments/1')).toEqual([
      200,
      { id: 1, postId: 1, body: 'On hello' },
    ])
    expect(await call('/posts/hello/comments/2')).toEqual([
      404,
      { message: 'No Comment found.', error: 'Not Found', statusCode: 404 },
    ])
    expect((await call('/posts/hello/comments/abc'))[0]).toBe(404)
    expect(await call('/posts/nope/comments/1')).toEqual([
      404,
      { message: 'No Post found.', error: 'Not Found', statusCode: 404 },
    ])
  } finally {
    if (child.exitCode === null) {
      const stopped = new Promise((done) => child.once('exit', done))
      stopGroup(child)
      await stopped
    }
    renameSync(join(app, 'src-moved'), join(app, 'src'))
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
