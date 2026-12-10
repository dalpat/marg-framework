/**
 * Request classes and policies in a running app (fixtures/auth-app), on every test database:
 * SQLite always, PostgreSQL and MySQL when their URLs are set (see db-helpers.ts). The fake
 * login: the user whose id is in the X-User-Id header (see the fixture's bootstrap/app.ts).
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { AuthorizationException, authorize, can } from '../src/auth/index.js'
import { type RunningApp, startApp } from '../src/core/index.js'
import { createDatabase, openDatabase } from '../src/db/connect.js'
import { findMigrationFiles, Migrator } from '../src/db/migrator.js'
import type { AnyKysely } from '../src/db/schema.js'
import { LogManager } from '../src/log/index.js'
import { settingsFor, testDatabases } from './db-helpers.js'
import { Post } from './fixtures/auth-app/src/models/Post.js'
import { Role } from './fixtures/auth-app/src/models/Role.js'
import { Tag } from './fixtures/auth-app/src/models/Tag.js'
import { User } from './fixtures/auth-app/src/models/User.js'
import { PostPolicy } from './fixtures/auth-app/src/policies/PostPolicy.js'
import { Ownership } from './fixtures/auth-app/src/services/Ownership.js'

const fixture = join(import.meta.dirname, 'fixtures/auth-app')

/** A database of its own for this file, with the fixture's tables. */
async function openTestDatabase(url: string, driver: string) {
  let admin: AnyKysely | undefined
  let name: string | undefined
  let folder: string | undefined
  if (driver === 'sqlite') {
    folder = mkdtempSync(join(import.meta.dirname, '.tmp-auth-'))
    url = `sqlite:${join(folder, 'database.sqlite')}`
  } else {
    name = `marg_auth_${process.pid}_${Math.random().toString(36).slice(2, 8)}`
    const serverUrl = new URL(url)
    serverUrl.pathname = `/${name}`
    admin = await openDatabase(settingsFor(url), import.meta.dirname)
    url = serverUrl.toString()
  }
  const settings = settingsFor(url)
  await createDatabase(settings, import.meta.dirname)
  const db = await openDatabase(settings, import.meta.dirname)
  await new Migrator(
    db,
    settings,
    findMigrationFiles({ directory: fixture, extension: '.ts' }),
  ).migrate()
  await db.destroy()
  return {
    url,
    async drop() {
      if (folder !== undefined) rmSync(folder, { recursive: true, force: true })
      if (admin !== undefined && name !== undefined) {
        await sql`drop database if exists ${sql.id(name)}`.execute(admin)
        await admin.destroy()
      }
    },
  }
}

test('outside a running app, a policy check says to start the app first', async () => {
  const post = new Post({ title: 'A post', userId: 1 })
  await expect(new User().can('update', post)).rejects.toThrow(
    "Marg does not know the policy of Post: no app is running. Marg links each model to its policy (`extends Model<'posts', PostPolicy>`) when the app starts.",
  )
})

for (const database of testDatabases()) {
  describe(`requests and policies on ${database.driver}`, () => {
    let opened: Awaited<ReturnType<typeof openTestDatabase>>
    let app: RunningApp
    const warnings: string[] = []
    let asha: User // verified, owns posts
    let ravi: User // verified
    let neha: User // not verified
    let editor: User
    let admin: User

    beforeAll(async () => {
      opened = await openTestDatabase(database.url, database.driver)
      for (const name of ['DB_CONNECTION', 'DB_HOST', 'DB_PORT', 'DB_DATABASE'])
        vi.stubEnv(name, '')
      vi.stubEnv('DATABASE_URL', opened.url)
      vi.spyOn(LogManager.prototype, 'write').mockImplementation((level, message) => {
        if (level === 'warning') warnings.push(message)
      })
      app = await startApp(join(fixture, 'bootstrap/app.ts'), { port: 0, logs: false })
    })

    afterAll(async () => {
      await app?.close()
      vi.unstubAllEnvs()
      vi.restoreAllMocks()
      await opened?.drop()
    })

    beforeEach(async () => {
      for (const model of [Post, Tag, Role, User] as const) {
        await (model as typeof Post).query().delete()
      }
      const user = (name: string, verified = true) =>
        User.create({
          name,
          email: `${name.toLowerCase()}@example.com`,
          password: 'secret',
          emailVerifiedAt: verified ? new Date() : null,
        })
      asha = await user('Asha')
      ravi = await user('Ravi')
      neha = await user('Neha', false)
      editor = await user('Editor')
      admin = await user('Admin')
      await editor.roles().attach(await Role.create({ name: 'editor' }))
      await admin.roles().attach(await Role.create({ name: 'super-admin' }))
    })

    /** Sends a JSON request as `user` (or as a guest). */
    async function send(method: string, path: string, body?: unknown, user?: User) {
      const response = await fetch(`${app.url}/api${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          ...(user ? { 'x-user-id': String(user.id) } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const text = await response.text()
      return { status: response.status, body: text === '' ? undefined : JSON.parse(text) }
    }

    const newPost = (owner: User, fields: { title?: string; published?: boolean } = {}) =>
      Post.create({ title: 'A post', userId: owner.id, ...fields })

    describe('requests', () => {
      test('a valid request reaches the controller with only the validated fields', async () => {
        const created = await send(
          'POST',
          '/posts',
          { title: 'Hello', body: null, isAdmin: true, userId: 999 },
          asha,
        )
        expect(created.status).toBe(201)
        expect(created.body).toMatchObject({ title: 'Hello', body: null, userId: asha.id })
        // isAdmin and userId were dropped: the post belongs to the user making the request.
        expect((await Post.findOrFail(created.body.id)).userId).toBe(asha.id)
      })

      test('an invalid request is a 422 with Laravel’s JSON; the controller does not run', async () => {
        const response = await send('POST', '/posts', { title: '', published: 'maybe' }, asha)
        expect(response).toEqual({
          status: 422,
          body: {
            message: 'The title field is required. (and 1 more error)',
            errors: {
              title: ['The title field is required.'],
              published: ['The published field must be true or false.'],
            },
          },
        })
        expect(await Post.count()).toBe(0)
      })

      test('unique (checked in the database), with ignore for the row being updated', async () => {
        const taken = await newPost(ravi, { title: 'Taken' })
        expect(await send('POST', '/posts', { title: 'Taken' }, asha)).toEqual({
          status: 422,
          body: {
            message: 'The title has already been taken.',
            errors: { title: ['The title has already been taken.'] },
          },
        })
        // The post being updated may keep its own title.
        const own = await newPost(asha, { title: 'Mine' })
        const update = await send('PATCH', `/posts/${own.id}`, { title: 'Mine' }, asha)
        expect(update.status).toBe(200)
        const steal = await send('PATCH', `/posts/${own.id}`, { title: taken.title }, asha)
        expect(steal.status).toBe(422)
      })

      test('PATCH with one field changes only that field (sometimes)', async () => {
        const post = await newPost(asha, { title: 'Old title' })
        const response = await send('PATCH', `/posts/${post.id}`, { published: true }, asha)
        expect(response.status).toBe(200)
        expect(response.body).toMatchObject({ title: 'Old title', published: true })
        // A field that is sent is checked, required included.
        const empty = await send('PATCH', `/posts/${post.id}`, { title: '' }, asha)
        expect(empty.body.errors).toEqual({ title: ['The title field is required.'] })
      })

      test('every rule, exists against the database, nested keys; @Query() works next to it', async () => {
        const tag = await Tag.create({ name: 'news' })
        const valid = {
          name: 'Asha',
          email: 'asha@example.com',
          website: 'https://example.com',
          age: '30',
          price: 9.5,
          agree: 'true',
          birthday: '1996-05-04',
          status: 'draft',
          kind: 'blog',
          level: 2,
          code: 'ABC',
          password: 'secret123',
          passwordConfirmation: 'secret123',
          nickname: null,
          tags: [tag.id],
          users: [{ email: 'a@example.com', extra: 1 }],
          address: { city: 'Pune', zip: '41100', country: 'IN' },
          extra: 'dropped',
        }
        const ok = await send('POST', '/every-rule?echo=hi', valid)
        expect(ok).toEqual({
          status: 201,
          body: {
            validated: {
              name: 'Asha',
              email: 'asha@example.com',
              website: 'https://example.com',
              age: 30,
              price: 9.5,
              agree: true,
              birthday: '1996-05-04T00:00:00.000Z',
              status: 'draft',
              kind: 'blog',
              level: 2,
              code: 'ABC',
              password: 'secret123',
              nickname: null,
              tags: [tag.id],
              users: [{ email: 'a@example.com' }],
              address: { city: 'Pune', zip: '41100' },
            },
            echo: 'hi',
          },
        })

        const bad = await send('POST', '/every-rule', {
          name: 'A',
          email: 'nobody@example.com',
          website: 'example',
          age: 12,
          price: 2000,
          birthday: 'soon',
          status: 'gone',
          kind: 'Blog',
          level: 4,
          code: 'abc',
          password: 'short',
          tags: [tag.id, tag.id + 1000],
          users: [{ email: 'x' }],
          address: { zip: 'x' },
        })
        expect(bad.status).toBe(422)
        expect(bad.body.message).toBe(
          'The name field must be between 2 and 20 characters. (and 15 more errors)',
        )
        expect(bad.body.errors).toEqual({
          name: ['The name field must be between 2 and 20 characters.'],
          website: ['The website field must be a valid URL.'],
          age: ['The age field must be at least 18.'],
          price: ['The price field must be between 0 and 1000.'],
          agree: ['The agree field is required.'],
          birthday: ['The birthday field must be a valid date.'],
          status: ['The selected status is invalid.'],
          kind: ['The selected kind is invalid.'],
          level: ['The selected level is invalid.'],
          code: ['The code field format is invalid.'],
          password: ['The password field must be at least 8 characters.'],
          'users.0.email': ['The users.0.email field must be a valid email address.'],
          'address.city': ['The address.city field is required.'],
          'address.zip': ['The address.zip field format is invalid.'],
          email: ['The selected email is invalid.'],
          'tags.1': ['The selected tags.1 is invalid.'],
          // The checks in the database run last, after the other checks of every field.
        })
        expect(Object.keys(bad.body.errors)).toHaveLength(16)
      })

      test('custom messages and labels', async () => {
        expect((await send('POST', '/messages', { email: 'x' })).body).toEqual({
          message: 'Please enter a title. (and 2 more errors)',
          errors: {
            title: ['Please enter a title.'],
            email: ['That is not an email address.'],
            teamName: ['The team name field is required.'],
          },
        })
      })

      test('authorize() runs first: a denial is a 403 before validation', async () => {
        // An async authorize() that says no: 403 even though the body is invalid.
        expect(await send('POST', '/closed', {}, asha)).toEqual({
          status: 403,
          body: { message: 'This action is unauthorized.', error: 'Forbidden', statusCode: 403 },
        })
        // authenticated(): guests get 403 (before the rules), users pass.
        expect((await send('POST', '/members', {})).status).toBe(403)
        expect(await send('POST', '/members', { note: 'hi' }, ravi)).toEqual({
          status: 201,
          body: { note: 'hi', user: 'Ravi' },
        })
        // The policy's own message comes through (authorize() returns this.inspect(...)).
        expect(await send('POST', '/posts', { title: 'Hello' }, neha)).toEqual({
          status: 403,
          body: {
            message: 'Please verify your email address first.',
            error: 'Forbidden',
            statusCode: 403,
          },
        })
      })

      test('the current user: Auth.user(), Auth.id(), a guest is null', async () => {
        expect((await send('GET', '/me', undefined, ravi)).body).toEqual({
          user: expect.objectContaining({ id: ravi.id, name: 'Ravi' }),
          id: ravi.id,
          check: true,
          guest: false,
        })
        // Hidden fields stay hidden.
        expect((await send('GET', '/me', undefined, ravi)).body.user.password).toBeUndefined()
        expect((await send('GET', '/me')).body).toEqual({
          user: null,
          id: null,
          check: false,
          guest: true,
        })
      })
    })

    describe('policies', () => {
      test('update: the owner may; another user gets the policy’s message (403)', async () => {
        const post = await newPost(asha)
        expect((await send('PATCH', `/posts/${post.id}`, { title: 'New' }, asha)).status).toBe(200)
        expect(await send('PATCH', `/posts/${post.id}`, { title: 'Mine now' }, ravi)).toEqual({
          status: 403,
          body: { message: 'You do not own this post.', error: 'Forbidden', statusCode: 403 },
        })
        expect((await Post.findOrFail(post.id)).title).toBe('New')
      })

      test('denyAsNotFound() is a 404; authorize() in a controller', async () => {
        const post = await newPost(asha)
        expect(await send('DELETE', `/posts/${post.id}`, undefined, ravi)).toEqual({
          status: 404,
          body: { message: 'Not Found', statusCode: 404 },
        })
        expect(await send('DELETE', `/posts/${post.id}`, undefined, asha)).toEqual({
          status: 200,
          body: { deleted: true },
        })
      })

      test('typed checks on the user: the class for create, a model for update', async () => {
        const post = await newPost(asha)
        expect(await asha.can('update', post)).toBe(true)
        expect(await ravi.can('update', post)).toBe(false)
        expect(await ravi.cannot('update', post)).toBe(true)
        expect(await asha.can('create', Post)).toBe(true)
        expect(await neha.can('create', Post)).toBe(false)
        const answer = await neha.inspect('create', Post)
        expect(answer).toMatchObject({
          allowed: false,
          message: 'Please verify your email address first.',
          status: 403,
        })
        await expect(ravi.authorize('update', post)).rejects.toThrow(AuthorizationException)
        await expect(ravi.authorize('update', post)).rejects.toThrow('You do not own this post.')
        await expect(ravi.authorize('delete', post)).rejects.toMatchObject({ status: 404 })
        await expect(asha.authorize('update', post)).resolves.toBeUndefined()
      })

      test('before(): per policy (editors may update) and app-wide (a super-admin may do anything)', async () => {
        const post = await newPost(asha)
        // PostPolicy.before: editors may update any post, but not delete it.
        expect(await editor.can('update', post)).toBe(true)
        expect(await editor.can('delete', post)).toBe(false)
        // createApp({ authorization: { before } }): a super-admin (a role in the database).
        expect(await admin.can('update', post)).toBe(true)
        expect(await admin.can('delete', post)).toBe(true)
        expect((await send('DELETE', `/posts/${post.id}`, undefined, admin)).status).toBe(200)
      })

      test('guests: denied, unless the policy method takes `user: User | null`', async () => {
        const published = await newPost(asha, { title: 'Out', published: true })
        const draft = await newPost(asha, { title: 'Draft' })
        // viewAny(user: User | null) and view(user: User | null, post): guests are let in.
        expect((await send('GET', '/posts')).body).toHaveLength(2)
        expect((await send('GET', `/posts/${published.id}`)).status).toBe(200)
        expect((await send('GET', `/posts/${draft.id}`)).status).toBe(403)
        expect((await send('GET', `/posts/${draft.id}`, undefined, asha)).status).toBe(200)
        // create(user: User): a guest is denied before the method runs.
        expect(await send('POST', '/posts', { title: 'Hi' })).toMatchObject({ status: 403 })
        // Outside a request there is no user: a guest.
        expect(await can('viewAny', Post)).toBe(true)
        await expect(authorize('update', draft)).rejects.toThrow('This action is unauthorized.')
      })

      test('policies use constructor injection (no @Injectable()), one instance from Nest', () => {
        const policy = app.nest.get(PostPolicy, { strict: false })
        expect(policy.ownership).toBeInstanceOf(Ownership)
        expect(app.nest.get(Ownership, { strict: false })).toBe(policy.ownership)
      })

      test('the policy comes from the extends line: Model and Authenticatable (a default export)', async () => {
        // Post extends Model<'posts', PostPolicy> (with `import type`): linked from the source.
        expect(await asha.can('view', await newPost(asha))).toBe(true)
        // User extends Authenticatable<'users', UserPolicy>: users may update only themselves.
        expect(await asha.can('update', asha)).toBe(true)
        expect(await asha.can('update', ravi)).toBe(false)
        // Tag names no policy: a clear error (TypeScript already says so; see auth-types.test.ts).
        await expect(asha.can('update' as never, new Tag())).rejects.toThrow(
          "Tag has no policy. Name it in the model's extends line: `class Tag extends Model<'tags', TagPolicy>` (src/models/Tag.ts), with the policy in src/policies/TagPolicy.ts.",
        )
      })

      test('roles are normal models (Spatie style): users ↔ roles through role_user', async () => {
        expect(await admin.hasRole('super-admin')).toBe(true)
        expect(await admin.hasRole('editor')).toBe(false)
        const withRoles = await User.query().with('roles').findOrFail(editor.id)
        expect(withRoles.roles.map((role) => role.name)).toEqual(['editor'])
      })

      test('start-up warns about a policy no model names', () => {
        expect(warnings).toEqual([
          "src/policies/DraftPolicy.ts: no model names DraftPolicy, so it is never used. Name it in the extends line of the model it is for: `class Draft extends Model<'drafts', DraftPolicy>`.",
        ])
      })
    })
  })
}
