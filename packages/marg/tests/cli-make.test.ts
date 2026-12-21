/**
 * The `make:` generators and `stub:publish`: the files they write (in the shape the docs show),
 * `--force`, short flags, the model's extends line, and that everything they make type-checks and
 * passes Biome inside a starter app. The CLI tests run the built `marg` (run `pnpm build` first).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import {
  makeCommand,
  makeController,
  makeMiddleware,
  makeModel,
  makePolicy,
  makeRequest,
  makeTest,
} from '../src/cli/make.js'
import { publishStubs, stubs } from '../src/cli/stubs.js'
import {
  biomeCommand,
  copyStarter,
  removeFolders,
  requireBuiltMarg,
  runMarg,
  runNode,
  typescriptCompiler,
} from './cli-helpers.js'

const folders: string[] = []
let appFolder: string
let output: string[]
const log = (line: string) => output.push(line)
const read = (file: string) => readFileSync(join(appFolder, file), 'utf8')

beforeAll(requireBuiltMarg)
afterAll(() => removeFolders(folders))
beforeEach(() => {
  appFolder = copyStarter(folders)
  output = []
})

describe('make:model', () => {
  test('writes the model; the table is the plural; names become class names', () => {
    makeModel({ appFolder, name: 'post', log })
    makeModel({ appFolder, name: 'blog_post', log })
    expect(read('src/models/Post.ts')).toBe(`import { Model } from 'marg/orm'

export class Post extends Model<'posts'> {
  //
}
`)
    expect(read('src/models/BlogPost.ts')).toContain(
      "export class BlogPost extends Model<'blog_posts'>",
    )
    expect(output).toEqual(['Created src/models/Post.ts', 'Created src/models/BlogPost.ts'])
    expect(() => makeModel({ appFolder, name: '../Evil', log })).toThrow(
      "'../Evil' cannot be a make:model name. Use a class name, like Post.",
    )
  })

  test('-p names the policy in the extends line; the policy denies until written', () => {
    makeModel({ appFolder, name: 'Post', policy: true, log })
    expect(read('src/models/Post.ts')).toBe(`import { Model } from 'marg/orm'
import type { PostPolicy } from '../policies/PostPolicy.js'

export class Post extends Model<'posts', PostPolicy> {
  //
}
`)
    const policy = read('src/policies/PostPolicy.ts')
    expect(policy).toContain(`import type { Post } from '../models/Post.js'
import type { User } from '../models/User.js'`)
    for (const method of [
      'viewAny(_user: User)',
      'view(_user: User, _post: Post)',
      'create(_user: User)',
      'update(_user: User, _post: Post)',
      'delete(_user: User, _post: Post)',
    ]) {
      expect(policy).toContain(`  ${method} {\n    return false\n  }`)
    }
  })

  test('--all: migration, factory, seeder, policy, requests and an API controller, plus the routes', () => {
    const now = new Date(2026, 11, 10, 9, 5, 7)
    makeModel({
      appFolder,
      name: 'Post',
      migration: true,
      factory: true,
      seed: true,
      controller: true,
      policy: true,
      requests: true,
      api: true,
      now,
      log,
    })
    expect(output).toEqual([
      'Created src/models/Post.ts',
      'Created database/migrations/2026_12_10_090507_create_posts_table.ts',
      'Created database/factories/PostFactory.ts',
      'Created database/seeders/PostSeeder.ts',
      'Created src/policies/PostPolicy.ts',
      'Created src/http/requests/StorePostRequest.ts',
      'Created src/http/requests/UpdatePostRequest.ts',
      'Created src/http/controllers/PostController.ts',
      '',
      'Add the routes to routes/api.ts:',
      '',
      "  import { PostController } from '../src/http/controllers/PostController.js'",
      '',
      "  Route.apiResource('/posts', PostController)",
      '',
      'Then run `marg route:types` (`marg dev` does this for you).',
      '',
    ])
    expect(read('database/migrations/2026_12_10_090507_create_posts_table.ts')).toContain(
      "schema.create('posts', (table) => {",
    )
    expect(
      read('src/http/requests/StorePostRequest.ts'),
    ).toBe(`import { FormRequest } from 'marg/http'
import { Post } from '../../models/Post.js'

export class StorePostRequest extends FormRequest {
  authorize() {
    return this.inspect('create', Post)
  }

  rules() {
    return {
      // title: rule.string().required().max(255), (rule is from marg/validation)
    }
  }
}
`)
    expect(
      read('src/http/requests/UpdatePostRequest.ts'),
    ).toBe(`import { FormRequest } from 'marg/http'

export class UpdatePostRequest extends FormRequest {
  authorize() {
    // this.route('post'): the Post of the URL, the one the controller gets. inspect() keeps
    // the policy's own message (or 404), like authorize() in the controller.
    return this.inspect('update', this.route('post'))
  }

  rules() {
    return {
      // title: rule.string().required().sometimes().max(255), (rule is from marg/validation)
    }
  }
}
`)
    expect(
      read('src/http/controllers/PostController.ts'),
    ).toBe(`import { HttpCode } from '@nestjs/common'
import { authorize } from 'marg/auth'
import { Post } from '../../models/Post.js'
import type { StorePostRequest } from '../requests/StorePostRequest.js'
import type { UpdatePostRequest } from '../requests/UpdatePostRequest.js'

export class PostController {
  /** GET /api/posts */
  async index() {
    await authorize('viewAny', Post)
    return Post.query().paginate(15)
  }

  /** POST /api/posts (StorePostRequest checks the policy) */
  store(request: StorePostRequest) {
    return Post.create(request.validated())
  }

  /** GET /api/posts/:post (Marg finds the Post, or answers 404) */
  async show(post: Post) {
    await authorize('view', post)
    return post
  }

  /** PUT or PATCH /api/posts/:post (UpdatePostRequest checks the policy) */
  update(post: Post, request: UpdatePostRequest) {
    return post.update(request.validated())
  }

  /** DELETE /api/posts/:post */
  @HttpCode(204)
  async destroy(post: Post) {
    await authorize('delete', post)
    await post.delete()
  }
}
`)
  })

  test('--parent=Post: a nested resource, scoped to the post, and the relations both ways', () => {
    makeModel({ appFolder, name: 'Post', log })
    output = []
    const now = new Date(2026, 11, 21, 9, 0, 0)
    makeModel({
      appFolder,
      name: 'Comment',
      migration: true,
      factory: true,
      controller: true,
      policy: true,
      requests: true,
      api: true,
      parent: 'Post',
      now,
      log,
    })
    expect(output.slice(-6)).toEqual([
      "  import { CommentController } from '../src/http/controllers/CommentController.js'",
      '',
      "  Route.apiResource('/posts.comments', CommentController)",
      '',
      'Then run `marg route:types` (`marg dev` does this for you).',
      '',
    ])
    expect(output).toContain('Added comments() to src/models/Post.ts: this.hasMany(Comment)')
    const controller = read('src/http/controllers/CommentController.ts')
    expect(controller).toContain(`  /** GET /api/posts/:post/comments */
  async index(post: Post) {
    await authorize('viewAny', Comment)
    return post.comments().paginate(15)
  }

  /** POST /api/posts/:post/comments (StoreCommentRequest checks the policy) */
  store(post: Post, request: StoreCommentRequest) {
    return post.comments().create(request.validated())
  }

  /** GET /api/posts/:post/comments/:comment (Marg finds the Comment of the post, or answers 404) */
  async show(comment: Comment) {`)
    expect(controller).toContain("import type { Post } from '../../models/Post.js'")
    expect(read('src/models/Comment.ts')).toContain(
      "import { Post } from './Post.js'\n\nexport class Comment extends Model<'comments', CommentPolicy> {\n" +
        '  post() {\n    return this.belongsTo(Post)\n  }\n}\n',
    )
    expect(read('src/models/Post.ts')).toContain(
      "import { Comment } from './Comment.js'\n\nexport class Post extends Model<'posts'> {\n" +
        '  comments() {\n    return this.hasMany(Comment)\n  }\n}\n',
    )
    expect(read('database/migrations/2026_12_21_090000_create_comments_table.ts')).toContain(
      "      table.id()\n      table.foreignId('post_id').constrained().cascadeOnDelete()\n",
    )
    expect(read('database/factories/CommentFactory.ts')).toContain('  postId: Post.factory(),\n')
    // make:controller too; --parent needs --model.
    output = []
    makeController({ appFolder, name: 'NoteController', model: 'Comment', parent: 'Post', log })
    expect(output).toContain("  Route.apiResource('/posts.notes', NoteController)")
    expect(read('src/http/controllers/NoteController.ts')).toContain('  async index(post: Post) {')
    expect(() =>
      makeController({ appFolder, name: 'XController', api: true, parent: 'Post', log }),
    ).toThrow('make:controller: --parent needs --model, like --model=Comment --parent=Post.')
  })

  test('without a policy, requests say no (no policy to ask); -c alone is a plain controller', () => {
    makeModel({ appFolder, name: 'Tag', requests: true, controller: true, log })
    expect(read('src/http/requests/StoreTagRequest.ts')).toContain('    return false\n')
    expect(read('src/http/controllers/TagController.ts')).toBe(
      'export class TagController {\n  //\n}\n',
    )
    // A plain controller has no resource methods yet: no route line (it would make no routes).
    expect(output.join('\n')).not.toContain('Route.')
    expect(read('src/models/Tag.ts')).toContain("extends Model<'tags'> {")
  })

  test('refuses to write over a file (and then writes nothing), unless --force', () => {
    makeModel({ appFolder, name: 'Post', log })
    writeFileSync(join(appFolder, 'src/models/Post.ts'), '// mine\n')
    expect(() => makeModel({ appFolder, name: 'Post', factory: true, log })).toThrow(
      'src/models/Post.ts already exists. Nothing was written. Add --force to write over it.',
    )
    expect(existsSync(join(appFolder, 'database/factories/PostFactory.ts'))).toBe(false)
    expect(read('src/models/Post.ts')).toBe('// mine\n')

    output = []
    makeModel({ appFolder, name: 'Post', factory: true, force: true, log })
    expect(output).toEqual([
      'Replaced src/models/Post.ts',
      'Created database/factories/PostFactory.ts',
    ])
    expect(read('src/models/Post.ts')).toContain('export class Post')
  })
})

describe('make:controller, make:request, make:policy, make:test, make:command', () => {
  test('make:controller: plain, --api (prints routes), --model (makes missing requests and policy)', () => {
    makeController({ appFolder, name: 'HomeController', log })
    expect(read('src/http/controllers/HomeController.ts')).toBe(
      'export class HomeController {\n  //\n}\n',
    )
    makeController({ appFolder, name: 'PhotoController', api: true, log })
    const photos = read('src/http/controllers/PhotoController.ts')
    expect(photos).toContain("  show(@Param('photo') id: string) {")
    expect(photos).toContain(
      "  destroy(@Param('photo') _id: string) {\n    // Delete it here.\n  }",
    )
    expect(output).toContain("  Route.apiResource('/photos', PhotoController)")
    expect(output.join('\n')).not.toContain('Route.put(')

    output = []
    makeController({ appFolder, name: 'VideoController', resource: true, log })
    expect(
      read('src/http/controllers/VideoController.ts'),
    ).toBe(`import { HttpCode, Param } from '@nestjs/common'

export class VideoController {
  /** GET /api/videos */
  index() {
    return []
  }

  /** GET /api/videos/create: what a form for a new one needs (defaults, choices) */
  create() {
    return {}
  }

  /** POST /api/videos */
  store() {
    return {}
  }

  /** GET /api/videos/:video */
  show(@Param('video') id: string) {
    return { id }
  }

  /** GET /api/videos/:video/edit: what a form to change it needs (its values, choices) */
  edit(@Param('video') id: string) {
    return { id }
  }

  /** PUT or PATCH /api/videos/:video */
  update(@Param('video') id: string) {
    return { id }
  }

  /** DELETE /api/videos/:video (204: the answer has no body) */
  @HttpCode(204)
  destroy(@Param('video') _id: string) {
    // Delete it here.
  }
}
`)
    expect(output).toEqual([
      'Created src/http/controllers/VideoController.ts',
      '',
      'Add the routes to routes/api.ts:',
      '',
      "  import { VideoController } from '../src/http/controllers/VideoController.js'",
      '',
      "  Route.resource('/videos', VideoController)",
      '',
      'Then run `marg route:types` (`marg dev` does this for you).',
      '',
    ])
    expect(() =>
      makeController({ appFolder, name: 'XController', resource: true, api: true, log }),
    ).toThrow('make:controller: use --resource (7 methods) or --api (5), not both.')

    makeModel({ appFolder, name: 'Comment', log })
    output = []
    makeController({ appFolder, name: 'CommentController', model: 'Comment', log })
    expect(output.slice(0, 5)).toEqual([
      'Created src/http/requests/StoreCommentRequest.ts',
      'Created src/http/requests/UpdateCommentRequest.ts',
      'Created src/policies/CommentPolicy.ts',
      'Created src/http/controllers/CommentController.ts',
      "Named CommentPolicy in src/models/Comment.ts: Comment extends Model<'comments', CommentPolicy>",
    ])
    expect(read('src/models/Comment.ts')).toContain(
      "export class Comment extends Model<'comments', CommentPolicy> {",
    )
  })

  test('make:request: authorize() says no until you say who may', () => {
    makeRequest({ appFolder, name: 'ImportRequest', log })
    expect(read('src/http/requests/ImportRequest.ts')).toBe(`import { FormRequest } from 'marg/http'

export class ImportRequest extends FormRequest {
  authorize() {
    // Who may send it? allowEveryone(), authenticated() (from marg/http) or this.can(…).
    return false
  }

  rules() {
    return {
      // title: rule.string().required().max(255), (rule is from marg/validation)
    }
  }
}
`)
  })

  test('make:middleware: a class with handle(request, next); prints how to attach it', () => {
    makeMiddleware({ appFolder, name: 'EnsureSubscribed', log })
    expect(
      read('src/http/middleware/EnsureSubscribed.ts'),
    ).toBe(`import type { Next, Request } from 'marg/http'

export class EnsureSubscribed {
  async handle(_request: Request, next: Next) {
    // Before the controller. To stop here: abort(403), or return response({ … }, 503).
    const response = await next()
    // After the controller: change the response, like response.header('X-Name', 'value').
    return response
  }
}
`)
    expect(output).toEqual([
      'Created src/http/middleware/EnsureSubscribed.ts',
      '',
      'Attach it to routes in routes/api.ts (or to many routes in bootstrap/app.ts):',
      '',
      "  import { EnsureSubscribed } from '../src/http/middleware/EnsureSubscribed.js'",
      '',
      "  Route.get('/reports', [ReportController, 'index']).middleware(EnsureSubscribed)",
      '',
    ])
  })

  test('make:policy names the policy in the model (also the user model), imports sorted', () => {
    makeModel({ appFolder, name: 'Post', log })
    makePolicy({ appFolder, name: 'PostPolicy', log }) // the model comes from the name
    expect(read('src/models/Post.ts')).toBe(`import { Model } from 'marg/orm'
import type { PostPolicy } from '../policies/PostPolicy.js'

export class Post extends Model<'posts', PostPolicy> {
  //
}
`)
    makePolicy({ appFolder, name: 'UserPolicy', model: 'User', log })
    const user = read('src/models/User.ts')
    expect(user).toMatch(
      /^import { Authenticatable } from 'marg\/auth'\nimport type { UserPolicy } from '..\/policies\/UserPolicy.js'\n/,
    )
    expect(user).toContain("export class User extends Authenticatable<'users', UserPolicy> {")
    // One import of User, not two, in the user's own policy.
    expect(read('src/policies/UserPolicy.ts').match(/import type \{ User \}/g)).toHaveLength(1)

    // A model that names another policy is left alone.
    output = []
    makePolicy({ appFolder, name: 'OtherPostPolicy', model: 'Post', log })
    expect(output).toContain(
      'Note: src/models/Post.ts names the policy PostPolicy. To use OtherPostPolicy, change it there.',
    )
    // No model: an empty policy.
    makePolicy({ appFolder, name: 'ReportPolicy', log })
    expect(read('src/policies/ReportPolicy.ts')).toMatch(/^export class ReportPolicy \{\n/)
  })

  test('make:test: kebab-case .test.ts files in tests/feature or tests/unit', () => {
    makeTest({ appFolder, name: 'PostTest', log })
    makeTest({ appFolder, name: 'CreatePostTest', unit: true, log })
    expect(output).toEqual([
      'Created tests/feature/post.test.ts',
      'Created tests/unit/create-post.test.ts',
    ])
    expect(read('tests/feature/post.test.ts')).toBe(`import { test } from 'marg/testing'

test('post', async ({ app }) => {
  const response = await app.getJson('/api/hello')

  response.assertOk()
})
`)
    expect(read('tests/unit/create-post.test.ts')).toContain("test('create post', () => {")
  })

  test('make:command: the name comes from the class (PrunePosts → posts:prune), or --command', () => {
    makeCommand({ appFolder, name: 'PrunePosts', log })
    makeCommand({ appFolder, name: 'SendWelcomeEmails', log })
    makeCommand({ appFolder, name: 'Inspire', log })
    makeCommand({ appFolder, name: 'Report', command: 'reports:weekly', log })
    expect(read('src/console/PrunePosts.ts')).toBe(`import { command } from 'marg/console'

export default command('posts:prune', {
  description: 'Prune posts',
  // arguments: { post: argument.number().required() },
  // options: { days: option.number().default(30) },
  async handle(_input, console) {
    console.success('posts:prune: done')
  },
})
`)
    expect(read('src/console/SendWelcomeEmails.ts')).toContain("command('welcome-emails:send'")
    expect(read('src/console/Inspire.ts')).toContain("command('app:inspire'")
    expect(read('src/console/Report.ts')).toContain("command('reports:weekly'")
    expect(() => makeCommand({ appFolder, name: 'X', command: 'Bad Name', log })).toThrow(
      "'Bad Name' cannot be a command name",
    )
  })
})

describe('stub:publish', () => {
  test('copies every template to stubs/; make: then uses the app copy', () => {
    expect(publishStubs({ appFolder, log })).toBe(0)
    expect(readdirSync(join(appFolder, 'stubs')).sort()).toEqual(Object.keys(stubs).sort())
    expect(output).toEqual([
      'Published 21 stubs to stubs/. The make: commands use them from now on.',
    ])

    writeFileSync(
      join(appFolder, 'stubs/model.stub'),
      "import { Model } from 'marg/orm'\n\n/** House style. */\nexport class {{ class }} extends Model<'{{ table }}'> {}\n",
    )
    makeModel({ appFolder, name: 'Post', log })
    expect(read('src/models/Post.ts')).toContain(
      "/** House style. */\nexport class Post extends Model<'posts'> {}",
    )

    // A second publish keeps the edited stub, unless --force.
    output = []
    publishStubs({ appFolder, log })
    expect(output[1]).toBe('Kept 21 stubs that were there already (--force writes over them).')
    expect(read('stubs/model.stub')).toContain('House style')
    publishStubs({ appFolder, force: true, log })
    expect(read('stubs/model.stub')).toBe(stubs['model.stub'])
  })
})

describe('the marg command', () => {
  test('short flags combine (-mfsc), --all, and everything made type-checks, passes Biome and its tests', {
    timeout: 180_000,
  }, () => {
    const run = (...args: string[]) => {
      const result = runMarg(appFolder, args)
      expect(result.stderr).toBe('')
      expect(result.status).toBe(0)
      return result.stdout
    }
    expect(run('make:model', 'Tag', '-mfsc')).toMatch(
      /^Created src\/models\/Tag\.ts\nCreated database\/migrations\/\d+_\d+_\d+_\d+_create_tags_table\.ts\nCreated database\/factories\/TagFactory\.ts\nCreated database\/seeders\/TagSeeder\.ts\nCreated src\/http\/controllers\/TagController\.ts\nWrote database\/types\.ts from the migrations\.\n$/,
    )
    const all = run('make:model', 'Post', '--all')
    expect(all).toContain("  Route.apiResource('/posts', PostController)\n")
    const nested = run('make:model', 'Comment', '--all', '--parent=Post')
    expect(nested).toContain("  Route.apiResource('/posts.comments', CommentController)\n")
    expect(read('src/models/Post.ts')).toContain("extends Model<'posts', PostPolicy>")
    // make:model -m updates database/types.ts, so the models type-check at once.
    expect(read('database/types.ts')).toContain('export interface PostsTable {')
    expect(read('database/types.ts')).toContain('export interface TagsTable {')

    run('make:controller', 'PhotoController', '--api')
    run('make:controller', 'VideoController', '--resource')
    run('make:controller', 'HomeController')
    // The printed resource lines, in routes/api.ts: they type-check and the app starts with them.
    const routes = join(appFolder, 'routes/api.ts')
    writeFileSync(
      routes,
      `${read('routes/api.ts').replace(
        "import { Route } from 'marg/http'\n",
        "import { Route } from 'marg/http'\n" +
          "import { CommentController } from '../src/http/controllers/CommentController.js'\n" +
          "import { PhotoController } from '../src/http/controllers/PhotoController.js'\n" +
          "import { PostController } from '../src/http/controllers/PostController.js'\n" +
          "import { VideoController } from '../src/http/controllers/VideoController.js'\n",
      )}
Route.apiResource('/posts', PostController)
Route.apiResource('/posts.comments', CommentController)
Route.apiResource('/photos', PhotoController)
Route.resource('/videos', VideoController)
`,
    )
    expect(run('route:types')).toBe('Wrote routes/types.ts from the routes.\n')
    expect(read('routes/types.ts')).toContain(
      "    'videos.edit': { path: '/api/videos/:video/edit'; parameters: 'video' }\n",
    )
    // The bound models, for this.route('post') in UpdatePostRequest.
    expect(read('routes/types.ts')).toContain(
      '  interface RouteModels {\n    comment: Comment\n    post: Post\n  }\n',
    )
    run('make:request', 'ImportRequest')
    run('make:middleware', 'EnsureSubscribed')
    run('make:policy', 'ReportPolicy')
    run('make:test', 'PostTest')
    run('make:test', 'MathTest', '--unit')
    run('make:command', 'PrunePosts')
    run('make:seeder', 'UserSeeder')

    // -m is short for --migration only on make:model.
    const unknown = runMarg(appFolder, ['make:request', 'X', '-m'])
    expect(unknown.status).toBe(1)
    expect(unknown.stderr).toContain('Unknown: -m')
    // Again: refused, then --force.
    const again = runMarg(appFolder, ['make:request', 'ImportRequest'])
    expect(again.status).toBe(1)
    expect(again.stderr).toContain('src/http/requests/ImportRequest.ts already exists')
    expect(runMarg(appFolder, ['make:request', 'ImportRequest', '--force']).stdout).toBe(
      'Replaced src/http/requests/ImportRequest.ts\n',
    )

    const app = runNode(appFolder, typescriptCompiler, ['--noEmit'])
    expect(app.output).toBe('')
    expect(app.status).toBe(0)
    const tests = runNode(appFolder, typescriptCompiler, ['--noEmit', '--project', 'tests'])
    expect(tests.output).toBe('')
    // Biome: no errors and no warnings (except the factory's unused `fake`, which is yours to use).
    const biome = runNode(appFolder, biomeCommand, [
      'check',
      'routes/types.ts',
      'src',
      'tests',
      'database/migrations',
      'database/seeders',
    ])
    expect(biome.output).toMatch(/Checked \d+ files in .*\. No fixes applied\.\n?$/)
    expect(biome.status).toBe(0)

    const marg = runMarg(appFolder, ['test', 'tests/feature/post.test.ts', 'tests/unit'])
    expect(`${marg.stdout}${marg.stderr}`).toMatch(/Tests\s+3 passed \(3\)/)
    expect(marg.status).toBe(0)
  })

  test('--help for built-in commands', () => {
    const help = runMarg(appFolder, ['make:model', '--help'])
    expect(help.status).toBe(0)
    expect(help.stdout).toContain('Usage:\n  marg make:model <name> [-mfscpR] [--api] [--all]')
    expect(help.stdout).toContain('-a, --all')
    expect(runMarg(appFolder, ['help', 'route:list']).stdout).toContain('--json')
  })
})
