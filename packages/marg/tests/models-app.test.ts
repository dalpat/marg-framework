/**
 * Models in a running app (HTTP, JSON, 404) and the seeding commands, on SQLite. The app is a copy
 * of fixtures/models-app (and of the starter, for its User model, factory and seeder).
 */
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  databaseSeed,
  databaseTypes,
  makeFactory,
  makeSeeder,
  migrate,
  migrateFresh,
} from '../src/cli/database.js'
import { startApp } from '../src/core/index.js'
import { openDatabase } from '../src/db/connect.js'
import type { AnyKysely } from '../src/db/schema.js'
import { settingsFor } from './db-helpers.js'

const fixture = resolve(import.meta.dirname, 'fixtures/models-app')
const starter = resolve(import.meta.dirname, '../../../starter')
let appFolder: string
let output: string[]
const log = (line: string) => output.push(line)

function copyApp(from: string) {
  cpSync(from, appFolder, {
    recursive: true,
    filter: (file) => !/node_modules|dist|\.sqlite$/.test(file),
  })
}

beforeEach(() => {
  appFolder = join(
    import.meta.dirname,
    `.tmp-models-${process.pid}-${Math.random().toString(36).slice(2)}`,
  )
  output = []
  for (const name of ['DB_CONNECTION', 'DATABASE_URL', 'DB_HOST', 'DB_PORT', 'DB_DATABASE']) {
    vi.stubEnv(name, '')
  }
  vi.stubEnv('APP_ENV', 'local')
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(appFolder, { recursive: true, force: true })
})

/** Runs `work` with the app's SQLite database. */
async function withAppDatabase<Result>(work: (db: AnyKysely) => Promise<Result>) {
  const db = await openDatabase(
    settingsFor(`sqlite:${join(appFolder, 'database/database.sqlite')}`),
    appFolder,
  )
  try {
    return await work(db)
  } finally {
    await db.destroy()
  }
}

const count = (table: string) =>
  withAppDatabase(async (db) => {
    const row = await db
      .selectFrom(table)
      .select((eb) => eb.fn.countAll().as('count'))
      .executeTakeFirstOrThrow()
    return Number(row.count)
  })

/** `  Name ......... STATUS` lines, without the dots and times. */
const statuses = () =>
  output
    .filter((line) => / \.{3,} /.test(line))
    .map((line) =>
      line
        .replace(/ \.+ /, ' ')
        .replace(/[\d.]+ms /, '')
        .trim(),
    )

test('the fixture’s database/types.ts is what db:types writes from its migrations', async () => {
  copyApp(fixture)
  rmSync(join(appFolder, 'database/types.ts'))
  await databaseTypes({ appFolder, log })
  expect(readFileSync(join(appFolder, 'database/types.ts'), 'utf8')).toBe(
    readFileSync(join(fixture, 'database/types.ts'), 'utf8'),
  )
})

test('a controller returns models and paginators as JSON (camelCase); findOrFail answers 404', async () => {
  copyApp(fixture)
  await migrate({ appFolder, log: () => {} })
  expect(await databaseSeed({ appFolder, log: () => {} })).toBe(0)
  const app = await startApp(join(appFolder, 'bootstrap/app.ts'), { port: 0, logs: false })
  try {
    const page = await fetch(`${app.url}/api/posts?sort=new&page=2`)
    expect(page.status).toBe(200)
    const body = (await page.json()) as {
      data: { id: number; published: unknown; publishedAt: unknown; author: object }[]
    }
    expect(Object.keys(body)).toEqual([
      'data',
      'currentPage',
      'perPage',
      'total',
      'lastPage',
      'from',
      'to',
      'path',
      'firstPageUrl',
      'lastPageUrl',
      'nextPageUrl',
      'prevPageUrl',
      'links',
    ])
    // Page URLs are full URLs, and keep the other query values (`sort`).
    expect(body).toMatchObject({
      currentPage: 2,
      perPage: 2,
      total: 3,
      lastPage: 2,
      from: 3,
      to: 3,
      path: `${app.url}/api/posts`,
      firstPageUrl: `${app.url}/api/posts?sort=new&page=1`,
      lastPageUrl: `${app.url}/api/posts?sort=new&page=2`,
      nextPageUrl: null,
      prevPageUrl: `${app.url}/api/posts?sort=new&page=1`,
      links: [
        {
          url: `${app.url}/api/posts?sort=new&page=1`,
          label: '« Previous',
          page: 1,
          active: false,
        },
        { url: `${app.url}/api/posts?sort=new&page=1`, label: '1', page: 1, active: false },
        { url: `${app.url}/api/posts?sort=new&page=2`, label: '2', page: 2, active: true },
        { url: null, label: 'Next »', page: null, active: false },
      ],
    })
    const post = body.data[0] as (typeof body.data)[number]
    expect(Object.keys(post)).toEqual([
      'id',
      'userId',
      'editorId',
      'title',
      'body',
      'published',
      'meta',
      'publishedAt',
      'publishOn',
      'votes',
      'createdAt',
      'updatedAt',
      'author',
    ])
    expect(post.published).toBe(true)
    expect(post.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/)
    // The author's hidden fields stay out.
    expect(Object.keys(post.author)).toEqual([
      'id',
      'name',
      'email',
      'emailVerifiedAt',
      'createdAt',
      'updatedAt',
    ])

    const one = await fetch(`${app.url}/api/posts/${post.id}`)
    expect(one.status).toBe(200)
    expect(((await one.json()) as { tags: unknown }).tags).toEqual([])

    const missing = await fetch(`${app.url}/api/posts/999`)
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({
      message: 'No Post found with id 999.',
      error: 'Not Found',
      statusCode: 404,
    })
  } finally {
    await app.close()
  }
})

test('db:seed runs DatabaseSeeder, which calls another seeder, in one transaction', async () => {
  copyApp(fixture)
  await migrate({ appFolder, log: () => {} })
  expect(await databaseSeed({ appFolder, log })).toBe(0)
  expect(output[0]).toBe('\n  Seeding the database.\n')
  expect(statuses()).toEqual([
    'DatabaseSeeder RUNNING',
    'PostSeeder RUNNING',
    'PostSeeder DONE',
    'DatabaseSeeder DONE',
  ])
  // 2 users, and 3 published posts that each made their own user.
  expect(await count('users')).toBe(5)
  expect(await count('posts')).toBe(3)

  // One seeder by name.
  output = []
  expect(await databaseSeed({ appFolder, log, name: 'PostSeeder' })).toBe(0)
  expect(statuses()).toEqual(['PostSeeder RUNNING', 'PostSeeder DONE'])
  expect(await count('posts')).toBe(6)

  // A seeder that fails leaves nothing behind.
  await expect(databaseSeed({ appFolder, log, name: 'FailingSeeder' })).rejects.toThrow(
    'This seeder fails on purpose.',
  )
  expect(await count('users')).toBe(8)

  await expect(databaseSeed({ appFolder, log, name: 'NoSuchSeeder' })).rejects.toThrow(
    'There is no seeder database/seeders/NoSuchSeeder.ts. The seeders are: DatabaseSeeder, FailingSeeder, PostSeeder. Create one with `marg make:seeder NoSuchSeeder`.',
  )
})

test('migrate:fresh --seed: fresh tables, then the seeders (the starter’s User, factory and seeder)', async () => {
  copyApp(starter)
  await migrate({ appFolder, log: () => {} })
  output = []
  expect(await migrateFresh({ appFolder, log, seed: true })).toBe(0)
  expect(statuses()).toContain('DatabaseSeeder DONE')
  const users = await withAppDatabase((db) =>
    db.selectFrom('users').select(['name', 'email', 'email_verified_at']).execute(),
  )
  expect(users).toEqual([
    { name: 'Test User', email: 'test@example.com', email_verified_at: expect.any(String) },
  ])

  // Again: the tables are fresh, so there is still one user.
  await migrateFresh({ appFolder, log: () => {}, seed: true })
  expect(await count('users')).toBe(1)
  // `migrate --seed` seeds after migrating. Here the seeder's fixed email is taken: it fails,
  // and its transaction leaves nothing behind.
  await expect(migrate({ appFolder, log: () => {}, seed: true })).rejects.toThrow(/UNIQUE/)
  expect(await count('users')).toBe(1)
})

test('db:seed in production asks first', async () => {
  copyApp(starter)
  await migrate({ appFolder, log: () => {} })
  vi.stubEnv('APP_ENV', 'production')
  const confirm = vi.fn(async () => false)
  expect(await databaseSeed({ appFolder, log, confirm })).toBe(1)
  expect(confirm).toHaveBeenCalledOnce()
  expect(await count('users')).toBe(0)
})

test('make:seeder and make:factory write the files', () => {
  copyApp(starter)
  const seederFile = makeSeeder({ appFolder, name: 'PostSeeder', log })
  expect(readFileSync(seederFile, 'utf8')).toBe(`import { seeder } from 'marg/orm'

export default seeder(async () => {
  //
})
`)
  const factoryFile = makeFactory({ appFolder, name: 'BlogPostFactory', log })
  expect(factoryFile).toBe(join(appFolder, 'database/factories/BlogPostFactory.ts'))
  expect(readFileSync(factoryFile, 'utf8')).toBe(`import { factory } from 'marg/orm'
import { BlogPost } from '../../src/models/BlogPost.js'

const BlogPostFactory = factory(BlogPost, (fake) => ({
  //
}))

export default BlogPostFactory

// Lets \`BlogPost.factory()\` know this factory's states.
declare module 'marg/orm' {
  interface ModelFactories {
    blog_posts: typeof BlogPostFactory
  }
}
`)
  expect(output).toEqual([
    'Created database/seeders/PostSeeder.ts',
    'Note: there is no model src/models/BlogPost.ts yet. The factory imports it from there.',
    'Created database/factories/BlogPostFactory.ts',
  ])
  expect(() => makeSeeder({ appFolder, name: 'PostSeeder', log })).toThrow(
    'database/seeders/PostSeeder.ts already exists.',
  )
  expect(() => makeSeeder({ appFolder, name: 'post seeder', log })).toThrow(
    "'post seeder' cannot be a make:seeder name. Use a class name, like PostSeeder.",
  )
  expect(existsSync(join(appFolder, 'database/factories/UserFactory.ts'))).toBe(true)
})
