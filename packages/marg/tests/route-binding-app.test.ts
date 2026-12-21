/**
 * Route model binding in a running app (fixtures/binding-app), on every test database: SQLite
 * always, PostgreSQL and MySQL when their URLs are set (db-helpers.ts). `show(post: Post)` on
 * `/posts/:post` gets the post; no row, or a value that can't be one, is a 404 (and on PostgreSQL
 * never a 500); `routeKey` and `.bindBy()`; nested routes check that the child belongs to the
 * parent; a guest gets 401 before any lookup; `this.route()` in a request class; middleware
 * reading the model; one query per model; `route()` with models.
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { afterAll, beforeAll, vi } from 'vitest'
import { currentFacadeRoot } from '../src/core/facade.js'
import { LogManager } from '../src/log/logger.js'
import { describe, expect, test } from '../src/testing/index.js'
import { testDatabases } from './db-helpers.js'
import { Comment } from './fixtures/binding-app/src/models/Comment.js'
import { Post } from './fixtures/binding-app/src/models/Post.js'
import { Profile } from './fixtures/binding-app/src/models/Profile.js'
import { Tag } from './fixtures/binding-app/src/models/Tag.js'
import { User } from './fixtures/binding-app/src/models/User.js'

test.override({ appFolder: join(import.meta.dirname, 'fixtures/binding-app') })
const logLevel = process.env.LOG_LEVEL

/** Two users, a post each, and a comment on each post. */
async function blog() {
  const ana = await User.create({ name: 'Ana', email: 'ana@example.com', password: 'x' })
  const bob = await User.create({ name: 'Bob', email: 'bob@example.com', password: 'x' })
  const first = await Post.create({ userId: ana.id, title: 'First', votes: 7 })
  const second = await Post.create({ userId: bob.id, title: 'Second' })
  const onFirst = await Comment.create({ postId: first.id, userId: bob.id, body: 'Nice' })
  const onSecond = await Comment.create({ postId: second.id, userId: ana.id, body: 'Hm' })
  return { ana, bob, first, second, onFirst, onSecond }
}

/** The SQL of the queries `work` makes that read or write one of the tables. */
async function queriesOn(tables: readonly string[], work: () => Promise<unknown>) {
  const logger = currentFacadeRoot()?.boundValue(LogManager) as LogManager
  const queries: string[] = []
  const stop = logger.listen((line) => {
    const sql = line.message.toLowerCase()
    if (line.level === 'debug' && tables.some((table) => new RegExp(`\\b${table}\\b`).test(sql))) {
      queries.push(line.message)
    }
  })
  try {
    await work()
  } finally {
    stop()
  }
  return queries
}

for (const database of testDatabases()) {
  describe(`on ${database.driver}`, () => {
    beforeAll(() => {
      process.env.DATABASE_URL = database.driver === 'sqlite' ? '' : database.url
      // Each query is a debug line: the tests count them (and nothing is written).
      process.env.LOG_LEVEL = 'debug'
      vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    })
    afterAll(() => {
      delete process.env.DATABASE_URL
      if (logLevel === undefined) delete process.env.LOG_LEVEL
      else process.env.LOG_LEVEL = logLevel
      vi.restoreAllMocks()
    })

    test('show(post: Post) gets the post of /posts/:post', async ({ app }) => {
      const { first } = await blog()
      ;(await app.getJson(`/api/posts/${first.id}`))
        .assertOk()
        .assertJson({ id: first.id, title: 'First' })
    })

    test('no row, or a value no row can have: 404 "No Post found.", no query, never a 500', async ({
      app,
    }) => {
      await blog()
      const values = ['999999', 'abc', '1.5', '99999999999999999999', '-0x1', '%00', '1e3', ' 1']
      for (const value of values) {
        const queries = await queriesOn(['posts'], async () => {
          ;(await app.getJson(`/api/posts/${value}`))
            .assertNotFound()
            .assertJson({ message: 'No Post found.' })
        })
        // Only a whole number that fits the id is looked up.
        expect(queries).toHaveLength(value === '999999' ? 1 : 0)
      }
      // A number too big for an integer column (PostgreSQL's int4 would fail on it).
      ;(await app.getJson('/api/by-votes/99999999999')).assertNotFound()
    })

    test('routeKey: Tag is bound by its name; .bindBy() picks the column for one route', async ({
      app,
    }) => {
      const { first } = await blog()
      await Tag.create({ name: 'php' })
      ;(await app.getJson('/api/tags/php')).assertOk().assertJson({ name: 'php' })
      ;(await app.getJson('/api/tags/rust'))
        .assertNotFound()
        .assertJson({ message: 'No Tag found.' })
      ;(await app.getJson('/api/by-title/First')).assertOk().assertJson({ id: first.id })
      ;(await app.getJson(`/api/by-title/${first.id}`)).assertNotFound()
      ;(await app.getJson('/api/by-votes/7')).assertOk().assertJson({ id: first.id })
      ;(await app.getJson('/api/by-votes/seven')).assertNotFound()
    })

    test('a uuid column (table.uuid()): any case matches on PostgreSQL; a bad value is a 404', async ({
      app,
    }) => {
      const uuid = randomUUID()
      // tags.uuid is not in the tests' shared database/types.ts.
      await Tag.create({ name: 'php', uuid } as never)
      ;(await app.getJson(`/api/tags-by-uuid/${uuid}`)).assertOk().assertJson({ name: 'php' })
      const upper = await app.getJson(`/api/tags-by-uuid/${uuid.toUpperCase()}`)
      // PostgreSQL's uuid ignores case, and so does MySQL's default collation; SQLite's text not.
      expect(upper.status).toBe(database.driver === 'sqlite' ? 404 : 200)
      for (const value of ['abc', `${uuid}0`, '1', uuid.replaceAll('-', '')]) {
        ;(await app.getJson(`/api/tags-by-uuid/${value}`)).assertNotFound()
      }
    })

    test('nested: the comment must belong to the post (through Post.comments())', async ({
      app,
    }) => {
      const { first, second, onFirst, onSecond } = await blog()
      ;(await app.getJson(`/api/posts/${first.id}/comments/${onFirst.id}`))
        .assertOk()
        .assertExactJson({ post: first.id, comment: onFirst.id })
      // Another post's comment.
      ;(await app.getJson(`/api/posts/${first.id}/comments/${onSecond.id}`))
        .assertNotFound()
        .assertJson({ message: 'No Comment found.' })
      ;(await app.getJson(`/api/posts/${second.id}/comments/${onSecond.id}`)).assertOk()
      ;(await app.getJson(`/api/posts/${first.id}/comments`)).assertOk().assertJsonCount(1)
      // index(post: Post): a missing or impossible post is a 404, not an empty (or full) list.
      for (const post of ['999999', 'abc']) {
        ;(await app.getJson(`/api/posts/${post}/comments`))
          .assertNotFound()
          .assertJson({ message: 'No Post found.' })
      }
      // The parent is checked first.
      ;(await app.getJson(`/api/posts/999999/comments/${onFirst.id}`))
        .assertNotFound()
        .assertJson({ message: 'No Post found.' })
    })

    test('nested through the child’s belongsTo (User has no profiles())', async ({ app }) => {
      const { ana, bob } = await blog()
      const profile = await Profile.create({ userId: ana.id, bio: 'Ana’s' })
      ;(await app.getJson(`/api/users/${ana.id}/profiles/${profile.id}`))
        .assertOk()
        .assertExactJson({ user: ana.id, profile: 'Ana’s' })
      ;(await app.getJson(`/api/users/${bob.id}/profiles/${profile.id}`))
        .assertNotFound()
        .assertJson({ message: 'No Profile found.' })
    })

    test('a method that takes only the comment: the post of the path is still checked', async ({
      app,
    }) => {
      const { ana, first, onFirst, onSecond } = await blog()
      const as = () => app.actingAs(ana)
      ;(await as().getJson(`/api/child/posts/${first.id}/comments/${onFirst.id}`))
        .assertOk()
        .assertExactJson({ comment: onFirst.id })
      // Another post's comment, a missing post, a post id no row can have.
      ;(await as().getJson(`/api/child/posts/${first.id}/comments/${onSecond.id}`))
        .assertNotFound()
        .assertJson({ message: 'No Comment found.' })
      for (const post of ['999999', 'abc']) {
        ;(await as().getJson(`/api/child/posts/${post}/comments/${onFirst.id}`))
          .assertNotFound()
          .assertJson({ message: 'No Post found.' })
      }
      // update (its request class reads this.route('post')) and destroy are not fooled either.
      ;(
        await as().patchJson(`/api/child/posts/${first.id}/comments/${onSecond.id}`, { body: 'X' })
      ).assertNotFound()
      ;(
        await as().deleteJson(`/api/child/posts/${first.id}/comments/${onSecond.id}`)
      ).assertNotFound()
      await app.assertDatabaseHas('comments', { id: onSecond.id, body: 'Hm' })
      ;(await as().patchJson(`/api/child/posts/${first.id}/comments/${onFirst.id}`, { body: 'Ok' }))
        .assertOk()
        .assertJson({ body: 'Ok' })
      ;(
        await as().deleteJson(`/api/child/posts/${first.id}/comments/${onFirst.id}`)
      ).assertNoContent()
    })

    test('@Param() plus the comment, and a deep chain that skips the post: all checked', async ({
      app,
    }) => {
      const { ana, first, second, onFirst, onSecond } = await blog()
      ;(await app.getJson(`/api/param/posts/${first.id}/comments/${onSecond.id}`)).assertNotFound()
      ;(await app.getJson(`/api/param/posts/${first.id}/comments/${onFirst.id}`))
        .assertOk()
        .assertExactJson({ post: String(first.id), comment: onFirst.id })
      const deep = (post: number, comment: number) =>
        app.getJson(`/api/users/${ana.id}/posts/${post}/comments/${comment}`)
      ;(await deep(first.id, onFirst.id))
        .assertOk()
        .assertExactJson({ user: ana.id, comment: onFirst.id })
      // Bob's post, under Ana: the post is checked against the user.
      ;(await deep(second.id, onSecond.id))
        .assertNotFound()
        .assertJson({ message: 'No Post found.' })
      ;(await deep(first.id, onSecond.id))
        .assertNotFound()
        .assertJson({ message: 'No Comment found.' })
    })

    test('middleware reads a parent the method does not take', async ({ app }) => {
      const { first, onFirst } = await blog()
      ;(await app.getJson(`/api/open/posts/${first.id}/comments/${onFirst.id}`)).assertOk()
      await first.update({ title: 'Closed' })
      ;(await app.getJson(`/api/open/posts/${first.id}/comments/${onFirst.id}`)).assertStatus(423)
    })

    test('.withoutScopedBindings() turns the check off; shallow routes have no parent to check', async ({
      app,
    }) => {
      const { first, second, onSecond } = await blog()
      ;(await app.getJson(`/api/any/posts/${first.id}/comments/${onSecond.id}`))
        .assertOk()
        .assertExactJson({ post: first.id, comment: onSecond.id })
      ;(await app.getJson(`/api/shallow/comments/${onSecond.id}`))
        .assertOk()
        .assertExactJson({ comment: onSecond.id, post: second.id })
      ;(await app.getJson(`/api/shallow/posts/${first.id}/comments`))
        .assertOk()
        .assertExactJson({ post: first.id })
    })

    test('a guest on an auth route gets 401, and no post is looked up', async ({ app }) => {
      const { first } = await blog()
      const queries = await queriesOn(['posts'], async () => {
        ;(await app.putJson(`/api/posts/${first.id}`, { title: 'X' })).assertUnauthorized()
        ;(await app.putJson('/api/posts/999999', { title: 'X' })).assertUnauthorized()
        ;(await app.getJson(`/api/open/posts/${first.id}`)).assertUnauthorized()
      })
      expect(queries).toEqual([])
    })

    test('this.route() in authorize() and rules(): the same post, loaded once', async ({ app }) => {
      const { ana, bob, first } = await blog()
      // Not Bob's post: the policy says no, with its own message (update and delete alike).
      ;(await app.actingAs(bob).putJson(`/api/posts/${first.id}`, { title: 'X' }))
        .assertForbidden()
        .assertJson({ message: 'You do not own this post.' })
      ;(await app.actingAs(bob).deleteJson(`/api/posts/${first.id}`))
        .assertForbidden()
        .assertJson({ message: 'You do not own this post.' })
      // rules() reads it too (in its message).
      ;(await app.actingAs(ana).putJson(`/api/posts/${first.id}`, {})).assertInvalid({
        title: `A title for post ${first.id}, please.`,
      })
      const queries = await queriesOn(['posts'], async () => {
        ;(await app.actingAs(ana).patchJson(`/api/posts/${first.id}`, { title: 'New' }))
          .assertOk()
          .assertJson({ id: first.id, title: 'New' })
      })
      // One select (the binding), one update: authorize(), rules() and update() share the post.
      expect(queries.map((sql) => sql.trim().split(/\s+/)[0]?.toLowerCase())).toEqual([
        'select',
        'update',
      ])
      ;(await app.actingAs(ana).deleteJson(`/api/posts/${first.id}`)).assertNoContent()
      await app.assertDatabaseMissing('posts', { id: first.id })
    })

    test('one query per model on a nested route', async ({ app }) => {
      const { first, onFirst } = await blog()
      const queries = await queriesOn(['posts', 'comments'], async () => {
        ;(await app.getJson(`/api/posts/${first.id}/comments/${onFirst.id}`)).assertOk()
      })
      expect(queries).toHaveLength(2)
      expect(queries[0]).toMatch(/posts/)
      expect(queries[1]).toMatch(/comments/)
    })

    test('middleware after auth reads the bound model; before it, a clear error', async ({
      app,
    }) => {
      const { ana, first } = await blog()
      ;(await app.actingAs(ana).getJson(`/api/open/posts/${first.id}`))
        .assertOk()
        .assertExactJson({ open: 'First' })
      await first.update({ title: 'Closed' })
      ;(await app.actingAs(ana).getJson(`/api/open/posts/${first.id}`))
        .assertStatus(423)
        .assertJson({ message: 'This post is closed.' })
      ;(await app.actingAs(ana).getJson('/api/open/posts/999999')).assertNotFound()

      const early = await app.actingAs(ana).getJson(`/api/early/posts/${first.id}`)
      expect(early.status).toBe(500)
    })

    test('route() with a model: its routeKey, or the route’s .bindBy() column', async ({ app }) => {
      const { first } = await blog()
      await Tag.create({ name: 'php' })
      ;(await app.getJson(`/api/links/${first.id}/php`)).assertOk().assertExactJson({
        post: `/api/posts/${first.id}`,
        byTitle: '/api/by-title/First',
        tag: '/api/tags/php',
      })
    })

    test('Nest’s own @Controller() routes follow Nest’s rules: no binding', async ({ app }) => {
      await blog()
      ;(await app.getJson('/api/nest/posts/abc')).assertOk().assertExactJson({ post: 'abc' })
    })
  })
}
