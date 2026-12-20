import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { readInjectionList, saveInjectionList } from '../src/core/read-source.js'
import { createDatabase, openDatabase } from '../src/db/connect.js'
import { findMigrationFiles, Migrator } from '../src/db/migrator.js'
import { settingsFor } from './db-helpers.js'

const folders: string[] = []

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

/** Writes files into a new folder and returns it. */
function writeApp(parent: string, files: Record<string, string>) {
  const folder = mkdtempSync(join(parent, 'marg-inject-'))
  folders.push(folder)
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, file)), { recursive: true })
    writeFileSync(join(folder, file), text)
  }
  return folder
}

test('marg build saves the list; production starts from it without loading the parser', async () => {
  // A copy inside tests/, so the copied app still finds @nestjs/* in node_modules.
  const folder = mkdtempSync(join(import.meta.dirname, '.tmp-'))
  folders.push(folder)
  cpSync(join(import.meta.dirname, 'fixtures/app'), folder, { recursive: true })
  const code = { directory: folder, extension: '.ts' }

  const file = saveInjectionList(code)

  expect(file).toBe(join(folder, 'bootstrap/cache/injection.json'))
  const list = JSON.parse(readFileSync(file, 'utf8'))
  expect(list.classes).toContainEqual({
    file: 'src/http/controllers/PostController.ts',
    className: 'PostController',
    exportName: 'PostController',
    parameters: [
      { name: 'posts', file: 'src/services/PostService.ts', exportName: 'PostService' },
      { name: 'mailer', file: 'src/services/Mailer.ts', exportName: 'default' },
      { name: 'moduleRef', package: '@nestjs/core', exportName: 'ModuleRef' },
    ],
  })

  // Start again from scratch, with the source reader and the parser made to fail if loaded.
  vi.resetModules()
  const loaded = vi.fn()
  vi.doMock('oxc-parser', () => {
    loaded('oxc-parser')
    throw new Error('oxc-parser must not be loaded')
  })
  vi.doMock('../src/core/read-source.js', () => {
    loaded('read-source')
    throw new Error('the source reader must not be loaded')
  })
  const { startApp } = await import('../src/core/start-app.js')

  const app = await startApp(join(folder, 'bootstrap/app.ts'), { port: 0, logs: false })
  try {
    const response = await fetch(`${app.url}/api/posts`)
    expect(await response.json()).toMatchObject({ posts: [{ title: 'HELLO' }], hasModuleRef: true })
  } finally {
    await app.close()
  }
  expect(loaded).not.toHaveBeenCalled()
  vi.doUnmock('oxc-parser')
  vi.doUnmock('../src/core/read-source.js')
})

test('marg build also saves method parameter types and policy links: request classes and policies work without the parser', async () => {
  const folder = mkdtempSync(join(import.meta.dirname, '.tmp-'))
  folders.push(folder)
  cpSync(join(import.meta.dirname, 'fixtures/auth-app'), folder, { recursive: true })
  const code = { directory: folder, extension: '.ts' }
  const settings = settingsFor(`sqlite:${join(folder, 'database.sqlite')}`)
  await createDatabase(settings, folder)
  const db = await openDatabase(settings, folder)
  await new Migrator(db, settings, findMigrationFiles(code)).migrate()
  await db.destroy()

  const list = JSON.parse(readFileSync(saveInjectionList(code), 'utf8'))
  // A controller method's parameter typed with a request class (next to Nest's @Param()).
  expect(list.methods).toContainEqual({
    file: 'src/http/controllers/PostController.ts',
    className: 'PostController',
    exportName: 'PostController',
    method: 'update',
    parameters: [
      { name: 'id' },
      {
        name: 'request',
        type: { file: 'src/http/requests/UpdatePostRequest.ts', exportName: 'UpdatePostRequest' },
        // No decorator: if it was no request class, nothing would fill it (a start-up error).
        needs: { kind: 'class', text: 'UpdatePostRequest' },
      },
    ],
  })
  // The policy each model names in its extends line (a default export for UserPolicy).
  expect(list.policies).toEqual([
    {
      file: 'src/models/Post.ts',
      className: 'Post',
      exportName: 'Post',
      policy: { file: 'src/policies/PostPolicy.ts', exportName: 'PostPolicy' },
    },
    {
      file: 'src/models/User.ts',
      className: 'User',
      exportName: 'User',
      policy: { file: 'src/policies/UserPolicy.ts', exportName: 'default' },
    },
  ])
  // A policy method that lets guests in (`user: User | null`).
  expect(list.methods).toContainEqual({
    file: 'src/policies/PostPolicy.ts',
    className: 'PostPolicy',
    exportName: 'PostPolicy',
    method: 'viewAny',
    parameters: [
      {
        name: '_user',
        optional: true,
        type: { file: 'src/models/User.ts', exportName: 'User' },
        needs: { kind: 'class', text: 'User' },
      },
    ],
  })

  vi.resetModules()
  vi.doMock('oxc-parser', () => {
    throw new Error('oxc-parser must not be loaded')
  })
  vi.doMock('../src/core/read-source.js', () => {
    throw new Error('the source reader must not be loaded')
  })
  vi.stubEnv('DATABASE_URL', `sqlite:${join(folder, 'database.sqlite')}`)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { startApp } = await import('../src/core/start-app.js')
  const { Logger } = await import('@nestjs/common')
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {})

  const app = await startApp(join(folder, 'bootstrap/app.ts'), { port: 0, logs: false })
  try {
    const invalid = await fetch(`${app.url}/api/messages`, { method: 'POST' })
    expect(invalid.status).toBe(422)
    // viewAny(user: User | null): a guest is let in. Post's policy came from the saved list.
    const posts = await fetch(`${app.url}/api/posts`)
    expect(await posts.json()).toEqual([])
    type Models = typeof import('./fixtures/auth-app/src/models/Post.js') &
      typeof import('./fixtures/auth-app/src/models/User.js')
    const { Post }: Models = await import(join(folder, 'src/models/Post.ts'))
    const { User }: Models = await import(join(folder, 'src/models/User.ts'))
    const { can } = await import('../src/auth/index.js')
    const draft = new Post({ title: 'Draft', userId: 1, published: false })
    expect(await can('view', draft)).toBe(false)
    expect(await new User({ id: 1 } as never).can('view', draft)).toBe(true)
  } finally {
    await app.close()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    vi.doUnmock('oxc-parser')
    vi.doUnmock('../src/core/read-source.js')
  }
})

test('marg build saves the constructor types of middleware: injection works without the parser', async () => {
  const folder = mkdtempSync(join(import.meta.dirname, '.tmp-'))
  folders.push(folder)
  cpSync(join(import.meta.dirname, 'fixtures/middleware-app'), folder, { recursive: true })
  const code = { directory: folder, extension: '.ts' }

  const list = JSON.parse(readFileSync(saveInjectionList(code), 'utf8'))
  expect(list.classes).toContainEqual({
    file: 'src/http/middleware/EnsureSubscribed.ts',
    className: 'EnsureSubscribed',
    exportName: 'EnsureSubscribed',
    parameters: [
      { name: 'billing', file: 'src/services/BillingService.ts', exportName: 'BillingService' },
    ],
  })

  vi.resetModules()
  vi.doMock('oxc-parser', () => {
    throw new Error('oxc-parser must not be loaded')
  })
  vi.doMock('../src/core/read-source.js', () => {
    throw new Error('the source reader must not be loaded')
  })
  const { startApp } = await import('../src/core/start-app.js')
  const app = await startApp(join(folder, 'bootstrap/app.ts'), { port: 0, logs: false })
  try {
    const free = await fetch(`${app.url}/api/reports`, { headers: { 'X-User': 'Ada' } })
    expect(free.status).toBe(402)
    const pro = await fetch(`${app.url}/api/reports`, {
      headers: { 'X-User': 'Ada', 'X-Plan': 'pro' },
    })
    expect(pro.status).toBe(200)
    // Trace gets its Visits service, and the global, group and route middleware run in order.
    const trace = await fetch(`${app.url}/api/trace`)
    expect(await trace.json()).toEqual({ trace: ['global', 'api', 'route'] })
    expect(trace.headers.get('x-after')).toBe('route,api,global')
  } finally {
    await app.close()
    vi.doUnmock('oxc-parser')
    vi.doUnmock('../src/core/read-source.js')
  }
})

const servicesSource = {
  'package.json': '{ "type": "module" }',
  'src/services/PostService.ts': 'export class PostService {}',
  'src/services/Clock.ts': 'export class Clock {}',
  'src/services/index.ts': [
    "export * from './PostService.js'",
    "export { Clock as SystemClock } from './Clock.js'",
  ].join('\n'),
}

test('imports are followed: tsconfig paths, re-exports, namespaces, same-file classes', () => {
  const folder = writeApp(tmpdir(), {
    ...servicesSource,
    // Comments and trailing commas, as tsconfig files may have.
    'tsconfig.json': `{
      // the app's shortcuts
      "compilerOptions": { "rootDir": ".", "paths": { "@/*": ["./src/*"], }, },
    }`,
    'src/http/controllers/PostController.ts': `
      import type { PostService } from '@/services/PostService.js'
      import { SystemClock } from '../../services/index.js'
      import * as services from '../../services/index.js'
      import type { Nope } from '@/services/Nope.js'

      class Base {}
      export { Base as BaseHelper }

      export default class PostController {
        constructor(a: PostService, b: SystemClock, c: services.PostService, d: Base, e: Nope) {}
      }
    `,
  })
  const expected = {
    file: 'src/http/controllers/PostController.ts',
    className: 'PostController',
    exportName: 'default',
    parameters: [
      { name: 'a', file: 'src/services/PostService.ts', exportName: 'PostService' },
      { name: 'b', file: 'src/services/Clock.ts', exportName: 'Clock' },
      { name: 'c', file: 'src/services/PostService.ts', exportName: 'PostService' },
      { name: 'd', file: 'src/http/controllers/PostController.ts', exportName: 'BaseHelper' },
      {
        name: 'e',
        problem:
          "Marg can't follow the import of `Nope` from '@/services/Nope.js': there is no such file.",
      },
    ],
  }

  // Tests run the source; `marg serve` runs dist/ and finds the source through tsconfig rootDir.
  expect(readInjectionList({ directory: folder, extension: '.ts' }).classes).toEqual([expected])
  expect(readInjectionList({ directory: join(folder, 'dist'), extension: '.js' }).classes).toEqual([
    expected,
  ])
})

test('only exported classes with constructor parameters are listed', () => {
  const folder = writeApp(tmpdir(), {
    ...servicesSource,
    'src/models/Money.ts': `
      class Hidden { constructor(a: string) {} }
      export class Money { constructor(readonly amount: number) {} }
      export class Empty {}
    `,
  })

  const { classes } = readInjectionList({ directory: folder, extension: '.ts' })

  // Money is listed (with its problem), but Marg only reports it if something injects Money.
  expect(classes).toEqual([
    {
      file: 'src/models/Money.ts',
      className: 'Money',
      exportName: 'Money',
      parameters: [
        {
          name: 'amount',
          problem:
            '`number` is not a class. Only classes can be injected; use @Inject(token) for interfaces.',
        },
      ],
    },
  ])
})

const policyApp = {
  'package.json': '{ "type": "module" }',
  'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
  'src/policies/PostPolicy.ts': 'export class PostPolicy {}',
  'src/policies/TagPolicy.ts': 'export default class TagPolicy {}',
  'src/policies/index.ts': "export { PostPolicy as ArticlePolicy } from './PostPolicy.js'",
  'src/policies/UserPolicy.ts': 'export class UserPolicy {}',
  'src/models/Article.ts': `import { Model } from 'marg/orm'
    import type { ArticlePolicy } from '@/policies/index.js'
    export class Article extends Model<'articles', ArticlePolicy> {}`,
  // A generic base model: its second type argument is its own type parameter, not a policy.
  'src/models/Base.ts': `import { Model } from 'marg/orm'
    export abstract class Base<T extends string, P> extends Model<T, P> {}`,
  'src/models/Plain.ts': `import { Model } from 'marg/orm'
    export class Plain extends Model<'plains'> {}`,
  'src/models/Post.ts': `import { Model } from 'marg/orm'
    import type { PostPolicy } from '../policies/PostPolicy.js'
    export class Post extends Model<'posts', PostPolicy> {}`,
  'src/models/Tag.ts': `import { Model } from 'marg/orm'
    import type TagPolicy from '@/policies/TagPolicy.js'
    export default class Tag extends Model<'tags', TagPolicy> {}`,
  'src/models/User.ts': `import { Authenticatable } from 'marg/auth'
    import type * as policies from '../policies/UserPolicy.js'
    export class User extends Authenticatable<'users', policies.UserPolicy> {}`,
}

test('the policy a model names in its extends line is read and linked: import type, default exports, paths, re-exports, Authenticatable', async () => {
  const folder = writeApp(tmpdir(), policyApp)
  const code = { directory: folder, extension: '.ts' }
  const list = readInjectionList(code)

  const link = (model: string, exportName: string, policy: string, policyExport: string) => ({
    file: `src/models/${model}.ts`,
    className: model,
    exportName,
    policy: { file: `src/policies/${policy}.ts`, exportName: policyExport },
  })
  expect(list.policies).toEqual([
    link('Article', 'Article', 'PostPolicy', 'PostPolicy'),
    link('Post', 'Post', 'PostPolicy', 'PostPolicy'),
    link('Tag', 'default', 'TagPolicy', 'default'),
    link('User', 'User', 'UserPolicy', 'UserPolicy'),
  ])

  // Imported now: an earlier test reset the modules, and the app's models import marg/orm anew.
  const { findPolicies } = await import('../src/core/discovery.js')
  const { policies, links, unlinked } = await findPolicies(code, list)
  const load = async (file: string) => (await import(join(folder, file))) as Record<string, unknown>
  const { PostPolicy } = await load('src/policies/PostPolicy.ts')
  const { default: TagPolicy } = await load('src/policies/TagPolicy.ts')
  const { UserPolicy } = await load('src/policies/UserPolicy.ts')
  expect(links.get((await load('src/models/Post.ts')).Post as never)).toBe(PostPolicy)
  expect(links.get((await load('src/models/Article.ts')).Article as never)).toBe(PostPolicy)
  expect(links.get((await load('src/models/Tag.ts')).default as never)).toBe(TagPolicy)
  expect(links.get((await load('src/models/User.ts')).User as never)).toBe(UserPolicy)
  expect(links.size).toBe(4)
  expect(new Set(policies)).toEqual(new Set([PostPolicy, TagPolicy, UserPolicy]))
  expect(unlinked).toEqual([])
})

test('a policy Marg cannot use stops start-up with every problem', async () => {
  const folder = writeApp(tmpdir(), {
    'package.json': '{ "type": "module" }',
    'src/policies/Shapes.ts': 'export interface ShapePolicy {}',
    'src/models/Shape.ts': `import { Model } from 'marg/orm'
      import type { ShapePolicy } from '../policies/Shapes.js'
      export class Shape extends Model<'shapes', ShapePolicy> {}`,
    'src/models/Note.ts': `import { Model } from 'marg/orm'
      class NotePolicy {}
      export class Note extends Model<'notes', NotePolicy> {}`,
  })
  const code = { directory: folder, extension: '.ts' }
  const { findPolicies, PolicyLinkError } = await import('../src/core/discovery.js')

  const starting = findPolicies(code, readInjectionList(code))

  await expect(starting).rejects.toThrow(PolicyLinkError)
  await expect(starting).rejects.toThrow(
    [
      'The app cannot start: Marg cannot link 2 models to their policies.',
      '  - src/models/Note.ts: Note: `NotePolicy` is a class in this file, but it is not exported. Add `export` in front of `class NotePolicy`.',
      '  - src/models/Shape.ts: Shape: `ShapePolicy` is an interface, but a policy must be a class.',
    ].join('\n'),
  )
})
